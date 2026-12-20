/**
 * Proof of the 0.50.4 memory migration on real brain copies (plan hafiza-uyum-goc, criteria 6-12).
 *
 *   HOME=<fake> node $TSX scripts/proof/memory-v2-migration.mts
 *
 * Run it with HOME (and CLAUDE_CONFIG_DIR) pointed at a fresh fake home: the in-process catch-up and
 * every CLI call read `homedir()`, so nothing lands in the real ~/.dreamcontext. The script refuses
 * to start when HOME is the real one. It writes nothing under this repo: every fixture is a local
 * `git clone --shared` (its own .git, no hooks, its remote removed, so nothing can be pushed) under
 * $PROOF_DIR (default $TMPDIR/hafiza-uyum-goc/proof). The real brains are only read.
 *
 * Inputs (env): PROOF_DC_BRAIN (the dreamcontext brain repo), PROOF_DC_AT (ed4e5db), PROOF_SECOND_BRAIN
 * (a second brain repo, required), PROOF_SECOND_AT (3a977a41), PROOF_BASE_SRC (src/ of the pre-change tree, for the
 * old fold), PROOF_REAL_HOME (where me.json, the pre-migrate personal rules and the bench cases are
 * read from), PROOF_CLI (default dist/index.js of this repo; build first).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const env = process.env;
const REAL_HOME = env.PROOF_REAL_HOME ?? '';
const HOME = homedir();
if (!REAL_HOME || HOME === REAL_HOME || !HOME.startsWith(tmpdir().replace(/\/$/, '')) && !HOME.startsWith('/tmp/') && !HOME.startsWith('/private/')) {
  console.error('Run with HOME set to a fresh fake home under the temp dir and PROOF_REAL_HOME set to the real one.');
  process.exit(2);
}
const CLI = env.PROOF_CLI ?? join(REPO, 'dist', 'index.js');
const DIR = env.PROOF_DIR ?? join(tmpdir(), 'hafiza-uyum-goc', 'proof');
const DC = env.PROOF_DC_BRAIN ?? join(REAL_HOME, 'projects', 'dreamcontext-brain');
const DC_AT = env.PROOF_DC_AT ?? 'ed4e5db';
const SECOND = env.PROOF_SECOND_BRAIN ?? (() => { throw new Error('PROOF_SECOND_BRAIN: the second brain repo to migrate'); })();
const SECOND_AT = env.PROOF_SECOND_AT ?? '3a977a41';
const BASE_SRC = env.PROOF_BASE_SRC ?? '';

const imp = <T,>(rel: string, root = join(REPO, 'src')): Promise<T> => import(pathToFileURL(join(root, rel)).href) as Promise<T>;
type RS = typeof import('../../src/lib/rules-store.js');
const rs = await imp<RS>('lib/rules-store.ts');
const oldRs: RS | null = BASE_SRC ? await imp<RS>('lib/rules-store.ts', BASE_SRC) : null;
const mt = await imp<typeof import('../../src/lib/memory-tags.js')>('lib/memory-tags.ts');
const ledger = await imp<typeof import('../../src/lib/migration-ledger.js')>('lib/migration-ledger.ts');
// The registry first: 0.50.4-memory-v2 -> memory-tag -> … -> migrations/index is a cycle the bundle orders.
await imp('migrations/index.ts');
const mig = await imp<typeof import('../../src/migrations/0.50.4-memory-v2.js')>('migrations/0.50.4-memory-v2.ts');
const recall = await imp<typeof import('../../src/lib/recall.js')>('lib/recall.ts');
const catchUp = await imp<typeof import('../../src/lib/project-catch-up.js')>('lib/project-catch-up.ts');

const out: string[] = [];
const say = (s = ''): void => { out.push(s); console.log(s); };
const fail: string[] = [];
const check = (ok: boolean, what: string): void => { if (!ok) fail.push(what); say(`${ok ? 'PASS' : 'FAIL'} ${what}`); };

// ─── Fixtures ───────────────────────────────────────────────────────────────

const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', '-c', 'core.hooksPath=/dev/null', ...a], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
const noLinks = (src: string): boolean => !lstatSync(src).isSymbolicLink();

function clone(name: string, repo: string, at: string, liveState: boolean, setup?: string): string {
  const dir = join(DIR, name);
  rmSync(dir, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', repo, dir], { stdio: 'ignore' });
  git(dir, 'remote', 'remove', 'origin');
  git(dir, 'checkout', '-q', '--detach', at);
  const ctx = join(dir, '_dream_context');
  if (liveState) cpSync(join(repo, '_dream_context', 'state'), join(ctx, 'state'), { recursive: true, filter: noLinks, force: true });
  // The un-migrated shape: no done marker, an older setup stamp.
  const kept = ledger.readLedger(ctx).filter((e) => !(e.version === mig.MEMORY_V2_VERSION && String(e.step).startsWith('memory-v2')));
  ledger.writeLedger(ctx, kept);
  if (setup) {
    const cfg = join(ctx, 'state', '.config.json');
    const c = existsSync(cfg) ? JSON.parse(readFileSync(cfg, 'utf-8')) : {};
    writeFileSync(cfg, `${JSON.stringify({ ...c, setupVersion: setup, taskBackend: 'local' }, null, 2)}\n`);
  }
  return dir;
}

function fakeHome(): void {
  const me = join(HOME, '.dreamcontext', 'me');
  mkdirSync(me, { recursive: true });
  cpSync(join(REAL_HOME, '.dreamcontext', 'me', 'me.json'), join(me, 'me.json'));
  const pre = join(REAL_HOME, '.dreamcontext', 'me', 'rules.json.pre-migrate');
  cpSync(existsSync(pre) ? pre : join(REAL_HOME, '.dreamcontext', 'me', 'rules.json'), join(me, 'rules.json'));
}

const cliEnv = { ...env, HOME, DREAMCONTEXT_BRAIN_SYNC: '0', DREAMCONTEXT_NO_UPDATE_CHECK: '1', CI: '1' };
function cli(dir: string, ...args: string[]): { out: string; stdout: string; ms: number; code: number } {
  const t = Date.now();
  const r = spawnSync('node', [CLI, ...args], { cwd: dir, env: cliEnv, encoding: 'utf-8', maxBuffer: 256 << 20, timeout: 10 * 60_000 });
  return { out: `${r.stdout ?? ''}${r.stderr ?? ''}`, stdout: r.stdout ?? '', ms: Date.now() - t, code: r.status ?? -1 };
}

// ─── Counts and views ───────────────────────────────────────────────────────

function ruleStores(ctx: string): Array<{ name: string; file: string }> {
  const out = [{ name: 'project', file: join(ctx, 'core', 'RULES.json') }];
  const people = join(ctx, 'people');
  if (existsSync(people)) for (const p of readdirSync(people)) {
    const f = join(people, p, 'rules.json');
    if (existsSync(f)) out.push({ name: `person:${p}`, file: f });
  }
  out.push({ name: 'general (fake HOME)', file: join(HOME, '.dreamcontext', 'me', 'rules.json') });
  return out;
}
type View = { id: string; text: string; status: string; paths: string[]; audience: string[] };
function views(file: string, lib: RS = rs): View[] {
  if (!existsSync(file)) return [];
  const store = lib.parseStore(readFileSync(file, 'utf-8'));
  return lib.deriveAll(store, new Date('2026-12-16T12:00:00Z')).map((v) => ({
    id: v.id, text: `${v.headline ?? ''}|${v.text ?? ''}`, status: String(v.status),
    paths: [...(v.paths ?? [])].sort(), audience: [...((v as { audience?: string[] }).audience ?? [])].sort(),
  }));
}
function mdUnder(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const s = lstatSync(p);
    if (s.isSymbolicLink()) continue;
    if (s.isDirectory()) mdUnder(p, acc); else if (n.endsWith('.md')) acc.push(p);
  }
  return acc;
}
const proseFiles = (ctx: string): string[] => [...mdUnder(join(ctx, 'core')).filter((f) => dirname(f) === join(ctx, 'core')), ...mdUnder(join(ctx, 'people')), ...mdUnder(join(ctx, 'knowledge'))];
const bulletsIn = (f: string): number => existsSync(f) ? readFileSync(f, 'utf-8').split('\n').filter((l) => /^\s*[-*] /.test(l)).length : 0;

interface Counts { rules: Record<string, number>; taggedRules: number; ruleIds: number; bullets: number; knowledge: number; tasks: number; sidecar: number; taggedBullets: number }
function counts(ctx: string): Counts {
  const rules: Record<string, number> = {};
  let tagged = 0; let ids = 0;
  for (const s of ruleStores(ctx)) { const v = views(s.file); rules[s.name] = v.length; ids += v.length; tagged += v.filter((x) => x.paths.length > 0 || x.audience.length > 0).length; }
  const side = mt.readMemoryTagsRaw(ctx).entries;
  return {
    rules, taggedRules: tagged, ruleIds: ids,
    bullets: bulletsIn(join(ctx, 'core', '0.soul.md')) + bulletsIn(join(ctx, 'core', '2.memory.md')),
    knowledge: mdUnder(join(ctx, 'knowledge')).length,
    tasks: existsSync(join(ctx, 'state')) ? readdirSync(join(ctx, 'state')).filter((n) => n.endsWith('.md')).length : 0,
    sidecar: Object.keys(side).length,
    taggedBullets: Object.values(side).filter((t) => Array.isArray((t as { paths?: unknown }).paths) && ((t as { paths: unknown[] }).paths.length > 0)).length,
  };
}
function snapshotOf(ctx: string): { prose: Map<string, string>; views: Map<string, View[]> } {
  const prose = new Map(proseFiles(ctx).map((f) => [relative(ctx, f), readFileSync(f, 'utf-8')]));
  return { prose, views: new Map(ruleStores(ctx).map((s) => [s.name, views(s.file)])) };
}
const frontmatter = (t: string): string => (t.startsWith('---\n') ? t.slice(0, t.indexOf('\n---', 4) + 4) : '');
// C3: generated views (the rule views) may be re-rendered or renamed; the soul may gain its notice block.
const generated = (t: string): boolean => /^generated:\s*true\s*$/m.test(frontmatter(t));
const NOTICE = /<!-- dc:update-notice -->\n[\s\S]*?<!-- \/dc:update-notice -->\n?/g;
const withoutNotice = (t: string): string => t.replace(NOTICE, '');
function linesKept(before: string, after: string): boolean {
  const a = after.split('\n'); let j = 0;
  for (const l of before.split('\n')) { while (j < a.length && a[j] !== l) j++; if (j === a.length) return false; j++; }
  return true;
}
function backups(): string[] {
  const d = join(HOME, '.dreamcontext', 'backups', 'memory-migration');
  return existsSync(d) ? readdirSync(d) : [];
}
function doctor(dir: string): { errors: number; kinds: Set<string>; orphans: number } {
  // stdout only: a warning on stderr after the JSON would break the parse.
  const r = cli(dir, 'doctor', '--json');
  let rep: Record<string, unknown> = {};
  try { rep = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); } catch {
    writeFileSync(join(DIR, `doctor-unparsed-${relative(DIR, dir).replace(/\W+/g, '-')}.txt`), r.out);
    return { errors: -1, kinds: new Set(), orphans: -1 };
  }
  const items = (Object.values(rep).find((v) => Array.isArray(v) && v.length > 0 && typeof v[0] === 'object') ?? []) as Array<{ status?: string; code?: string; name?: string; evidence?: { count?: number } }>;
  const warn = items.filter((i) => i.status === 'warn');
  const orphan = items.find((i) => i.code === 'doctor/memory-orphan-tags');
  return {
    errors: items.filter((i) => i.status === 'error').length,
    kinds: new Set(warn.map((i) => i.code ?? i.name ?? '?')),
    orphans: orphan && orphan.status !== 'ok' ? (orphan.evidence?.count ?? 1) : 0,
  };
}
function doneEntry(ctx: string): { executor: string; summary: string } | null {
  const e = ledger.readLedger(ctx).filter((x) => x.step === mig.MEMORY_V2_DONE).pop();
  return e ? { executor: String(e.executor), summary: String(e.summary ?? '') } : null;
}
const runOf = (summary: string): string | null => /memory undo (migrate-[a-z0-9-]+)/.exec(summary)?.[1] ?? null;
const leftOf = (summary: string): number => Number(/(\d+) left for the next sleep/.exec(summary)?.[1] ?? 0);

// ─── Recall (criterion 8, BM25 proxy: same questions, same selector, before vs after) ─────

const realCases = ((): Array<{ brain: string; prompt: string; needed: string[]; helped: string[] }> => {
  const f = join(REAL_HOME, '.dreamcontext', 'memory-bench', 'cases', 'real.json');
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf-8')).cases : [];
})();
function recallLists(ctx: string, brain: string): string[][] {
  const corpus = recall.buildCorpus(ctx);
  return realCases.filter((c) => c.brain === brain).map((c) => recall.bm25Search(c.prompt, corpus, 8).map((h) => h.doc.relPath));
}
function recallScore(lists: string[][], brain: string): number {
  const cs = realCases.filter((c) => c.brain === brain);
  let hit = 0; let n = 0;
  cs.forEach((c, i) => { const need = [...c.needed, ...c.helped]; if (!need.length) return; n++; if (need.some((p) => lists[i].some((x) => x.endsWith(p)))) hit++; });
  return n ? Math.round((1000 * hit) / n) / 10 : NaN;
}

// ─── The brains ─────────────────────────────────────────────────────────────

rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
fakeHome();
say(`# memory-v2 migration proof (${new Date().toISOString()})`);
say(`CLI ${CLI}; fixtures ${DIR}; fake HOME ${HOME}`);

const migrated: Array<{ key: string; dir: string; run: string | null; pre: ReturnType<typeof snapshotOf> }> = [];
for (const b of [
  { key: 'dc', label: `dreamcontext brain ${DC_AT} + live state`, repo: DC, at: DC_AT, live: true },
  { key: 'second', label: `second brain ${SECOND_AT}`, repo: SECOND, at: SECOND_AT, live: false },
]) {
  say(`\n## ${b.label}`);
  const dir = clone(`${b.key}-old`, b.repo, b.at, b.live, '0.50.3');
  const ctx = join(dir, '_dream_context');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'fixture: un-migrated');
  // `update` from 0.50.3 also runs every other step since then (rule view rename, asset refresh, …).
  // Run those first with the memory step held, so the checks below measure the memory step alone.
  mig.markMemoryV2Done(ctx, 'proof: memory step held for the first update');
  const other = cli(dir, 'update', '--yes');
  ledger.writeLedger(ctx, ledger.readLedger(ctx).filter((e) => !(e.version === mig.MEMORY_V2_VERSION && String(e.step).startsWith('memory-v2'))));
  const otherProse = git(dir, 'status', '--porcelain', '--', '_dream_context/core', '_dream_context/knowledge', '_dream_context/people').trim().split('\n').filter(Boolean);
  say(`other update steps first (memory step held): exit ${other.code}; prose/core paths they changed: ${otherProse.length} (${otherProse.map((l) => l.slice(3)).join(', ')})`);
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'fixture: other steps done, memory not moved');
  const c0 = counts(ctx);
  const s0 = snapshotOf(ctx);
  const d0 = doctor(dir);
  const r0 = recallLists(ctx, b.key);
  const bk0 = backups().length;
  say(`trace before: ${mig.hasTaggingTrace(ctx)}`);

  const up = cli(dir, 'update', '--yes');
  const done = doneEntry(ctx);
  const run = done ? runOf(done.summary) : null;
  say(`update --yes: exit ${up.code}, ${(up.ms / 1000).toFixed(1)} s; step: ${done?.executor ?? 'no marker'}: ${done?.summary ?? ''}`);
  check(up.code === 0 && !!done && !!run, `${b.key}: update migrates (marker + run id)`);
  check(backups().length === bk0 + 1, `${b.key}: one backup made`);
  const c1 = counts(ctx);
  const s1 = snapshotOf(ctx);
  say('\n| | before | after |\n|---|---|---|');
  for (const k of Object.keys(c0.rules)) say(`| rules ${k} | ${c0.rules[k]} | ${c1.rules[k] ?? 0} |`);
  for (const k of ['taggedRules', 'bullets', 'knowledge', 'tasks', 'sidecar', 'taggedBullets'] as const) say(`| ${k} | ${c0[k]} | ${c1[k]} |`);
  say(`| leftForSleep | - | ${leftOf(done?.summary ?? '')} |`);

  // C3 invariants.
  let lost = 0; let fm = 0; let added = 0; let regen = 0;
  const offFiles: string[] = [];
  for (const [f, t] of s0.prose) {
    const a = s1.prose.get(f) ?? '';
    if (generated(t)) { if (a !== t) regen++; continue; }
    if (!linesKept(t, a)) { lost++; offFiles.push(f); }
    if (frontmatter(t) !== frontmatter(a)) { fm++; offFiles.push(f); }
    if (withoutNotice(a) !== withoutNotice(t)) { added++; offFiles.push(f); }
  }
  const newProse = [...s1.prose.keys()].filter((f) => !s0.prose.has(f) && !generated(s1.prose.get(f) ?? ''));
  if (offFiles.length || newProse.length) say(`prose off: ${[...new Set(offFiles)].join(', ')}; new: ${newProse.join(', ')}`);
  say(`generated rule views re-rendered (allowed by C3): ${regen}`);
  check(lost === 0, `${b.key}: every prose line kept (${s0.prose.size} files)`);
  check(fm === 0, `${b.key}: no frontmatter changed`);
  check(added === 0 && newProse.length === 0, `${b.key}: no prose body changed but the soul's notice`);
  let viewBad = 0;
  for (const [store, before] of s0.views) {
    const after = new Map((s1.views.get(store) ?? []).map((v) => [v.id, v]));
    for (const v of before) {
      const a = after.get(v.id);
      if (!a || a.text !== v.text || a.status !== v.status) { viewBad++; continue; }
      if (v.paths.length > 0 && a.paths.join() !== v.paths.join()) viewBad++;
      if (v.audience.length > 0 && a.audience.join() !== v.audience.join()) viewBad++;
    }
  }
  check(viewBad === 0, `${b.key}: every rule id kept, same store/text/status; only empty paths/audience filled`);

  const d1 = doctor(dir);
  const newKinds = [...d1.kinds].filter((k) => !d0.kinds.has(k));
  say(`doctor: errors ${d0.errors} -> ${d1.errors}; warning kinds ${d0.kinds.size} -> ${d1.kinds.size}; new: ${newKinds.join(', ') || 'none'}`);
  check(d1.errors <= d0.errors && newKinds.length === 0, `${b.key}: doctor no new error, no new warning kind`);

  const r1 = recallLists(ctx, b.key);
  const same = r0.filter((l, i) => l.join() === r1[i].join()).length;
  say(`recall (BM25 top 8, ${r0.length} real questions): needed/helped hit ${recallScore(r0, b.key)}% -> ${recallScore(r1, b.key)}%; identical lists ${same}/${r0.length}`);
  if (Number.isNaN(recallScore(r0, b.key))) say(`recall: ${b.key} has no labelled cases (needed/helped empty); identical lists ${same}/${r0.length} is the evidence, not scored`);
  else check(Math.abs(recallScore(r1, b.key) - recallScore(r0, b.key)) <= 2, `${b.key}: recall within +-2 points`);

  // Criterion 10: a second run writes nothing.
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'first run');
  const bk1 = backups().length;
  const runs1 = existsSync(join(HOME, '.dreamcontext', 'memory-runs')) ? readdirSync(join(HOME, '.dreamcontext', 'memory-runs')).length : 0;
  const up2 = cli(dir, 'update', '--yes');
  // The asset refresh stamps state/.install-manifest.json's updatedAt on every update: not this step.
  const st = git(dir, 'status', '--porcelain', '--', '.', ':(exclude)_dream_context/state/.install-manifest.json').trim();
  const runs2 = existsSync(join(HOME, '.dreamcontext', 'memory-runs')) ? readdirSync(join(HOME, '.dreamcontext', 'memory-runs')).length : 0;
  check(up2.code === 0 && st === '' && backups().length === bk1 && runs2 === runs1, `${b.key}: second update writes nothing (status '${st.split('\n')[0] ?? ''}')`);
  const again = mig.runMemoryV2(ctx, { home: HOME });
  check(again.detected === true, `${b.key}: step reports detected on the second run`);

  // Criterion 12: the first sleep packet.
  const sl = cli(dir, 'sleep', 'start', '--json');
  const pk = join(ctx, 'tmp', 'sleep', 'packet.md');
  const untagged = /(\d+) of (\d+)[^\n]*untagged|untagged[^\n]*?(\d+)/i.exec(sl.out);
  say(`sleep start: exit ${sl.code}; packet ${existsSync(pk) ? statSync(pk).size : 0} chars; tagging line: ${(sl.out.split('\n').find((l) => /tagging/i.test(l)) ?? '').slice(0, 200)}${untagged ? '' : ''}`);
  migrated.push({ key: b.key, dir, run, pre: s0 });
}
const livePk = join(DC, '_dream_context', 'tmp', 'sleep', 'packet.md');
say(`this Mac's last real packet: ${existsSync(livePk) ? statSync(livePk).size : 'none'} chars`);

// ─── Criterion 10: today's brains are detected, untouched, and fold the same ──────

const today: Array<{ key: string; dir: string }> = [];
for (const b of [{ key: 'dc', repo: DC, live: true }, { key: 'second', repo: SECOND, live: false }]) {
  const dir = clone(`${b.key}-now`, b.repo, 'HEAD', b.live);
  const ctx = join(dir, '_dream_context');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'fixture: today');
  const before = snapshotOf(ctx);
  const bk = backups().length;
  const up = cli(dir, 'update', '--yes');
  const changed = git(dir, 'status', '--porcelain', '--', '_dream_context/core', '_dream_context/knowledge', '_dream_context/people').trim();
  const done = doneEntry(ctx);
  check(up.code === 0 && changed === '' && backups().length === bk && done?.executor === 'detected', `${b.key} today: detected, nothing under core/knowledge/people changed, no backup (${done?.summary ?? 'no marker'})`);
  if (oldRs) {
    let diff = 0; let n = 0;
    for (const s of ruleStores(ctx)) {
      const a = views(s.file, oldRs).map((v) => JSON.stringify(v)); const c = views(s.file, rs).map((v) => JSON.stringify(v));
      n += a.length; diff += a.filter((x, i) => x !== c[i]).length + Math.abs(a.length - c.length);
    }
    check(diff === 0, `${b.key} today: every rule's view the same under the old and the new fold (${n} rules)`);
  }
  void before;
  today.push({ key: b.key, dir });
}

// ─── Criterion 9: two Macs merge ──────────────────────────────────────────────

function mergeCheck(label: string, x: string, y: string): void {
  const xc = join(x, '_dream_context'); const yc = join(y, '_dream_context');
  const files = ['core/RULES.json', ...readdirSync(join(xc, 'people')).filter((p) => existsSync(join(xc, 'people', p, 'rules.json'))).map((p) => `people/${p}/rules.json`)];
  let bad = 0; let dupe = 0; let total = 0;
  const m = join(DIR, `merged-${label}`);
  rmSync(m, { recursive: true, force: true });
  cpSync(x, m, { recursive: true, filter: (s) => !/\/\.git(\/|$)/.test(s) && noLinks(s) });
  for (const f of files) {
    const xs = existsSync(join(xc, f)) ? readFileSync(join(xc, f), 'utf-8') : '';
    const ys = existsSync(join(yc, f)) ? readFileSync(join(yc, f), 'utf-8') : '';
    const a = rs.mergeRulesStores([xs, ys]); const b2 = rs.mergeRulesStores([ys, xs]);
    if (!a || !b2) { bad++; continue; }
    const ids = a.rules.map((r) => r.id); dupe += ids.length - new Set(ids).size;
    const xv = new Map(views(join(xc, f)).map((v) => [v.id, v]));
    const av = rs.deriveAll(a, new Date('2026-12-16T12:00:00Z')); const bv = rs.deriveAll(b2, new Date('2026-12-16T12:00:00Z'));
    for (const v of av) {
      total++;
      const o = bv.find((w) => w.id === v.id);
      if (JSON.stringify(o?.paths) !== JSON.stringify(v.paths) || JSON.stringify((o as { audience?: unknown })?.audience) !== JSON.stringify((v as { audience?: unknown }).audience)) bad++;
      const xo = xv.get(v.id);
      // X's tags came from sleep or a person (no migrate- run on X): they must survive.
      if (xo && xo.paths.length > 0 && JSON.stringify([...(v.paths ?? [])].sort()) !== JSON.stringify(xo.paths)) bad++;
      if (xo && xo.audience.length > 0 && JSON.stringify([...((v as { audience?: string[] }).audience ?? [])].sort()) !== JSON.stringify(xo.audience)) bad++;
    }
    writeFileSync(join(m, '_dream_context', f), rs.serializeStore(a));
  }
  const xt = readFileSync(join(xc, 'core', 'memory-tags.json'), 'utf-8');
  const yt = existsSync(join(yc, 'core', 'memory-tags.json')) ? readFileSync(join(yc, 'core', 'memory-tags.json'), 'utf-8') : '';
  const t1 = mt.mergeMemoryTags([xt, yt]); const t2 = mt.mergeMemoryTags([yt, xt]);
  const marker = [t1, t2].some((t) => !t || t.includes('<<<<<<<'));
  const xe = JSON.parse(xt).entries ?? JSON.parse(xt);
  const me = t1 ? (JSON.parse(t1).entries ?? JSON.parse(t1)) : {};
  let sideBad = 0;
  for (const [id, e] of Object.entries(xe as Record<string, { run?: string }>)) if (!mt.isMigrationRun(e.run) && JSON.stringify(me[id]) !== JSON.stringify(e)) sideBad++;
  if (t1) writeFileSync(join(m, '_dream_context', 'core', 'memory-tags.json'), t1);
  const d = doctor(m);
  check(!marker && bad === 0 && dupe === 0 && sideBad === 0 && t1 === t2,
    `merge ${label}: both orders equal, no conflict marker, no duplicate id, X's person/sleep tags unchanged (${total} rules, ${Object.keys(xe).length} sidecar entries); orphan tags on the merged brain ${d.orphans} (sleep's work)`);
}
const dcY = migrated.find((m) => m.key === 'dc');
const dcX = today.find((t) => t.key === 'dc');
if (dcY && dcX) {
  mergeCheck('dc', dcX.dir, dcY.dir);
  // Undo Y's run, then merge again (criterion 9) and check the undo invariant (criterion 11).
  if (dcY.run) {
    const ctx = join(dcY.dir, '_dream_context');
    const pre = dcY.pre;
    const u = cli(dcY.dir, 'memory', 'undo', dcY.run, '--json');
    const post = snapshotOf(ctx);
    let vb = 0; let pb = 0;
    // The general store is shared by every brain in the fake HOME (the second brain's run wrote it too): brain stores only.
    for (const [s, v] of pre.views) if (!s.startsWith('general') && JSON.stringify(v) !== JSON.stringify(post.views.get(s))) vb++;
    const pbFiles: string[] = [];
    for (const [f, t] of pre.prose) if (!generated(t) && post.prose.get(f) !== t) { pb++; pbFiles.push(f); }
    if (pbFiles.length) say(`undo: prose off: ${pbFiles.join(', ')}`);
    check(u.code === 0 && vb === 0 && pb === 0, `dc: memory undo ${dcY.run} restores every rule view and prose body (stores off: ${vb}, files off: ${pb})`);
    mergeCheck('dc-after-undo', dcX.dir, dcY.dir);
  }
}

// ─── Criterion 11: catch-up migrates both with no command typed ──────────────

{
  const a = clone('dc-catchup', DC, DC_AT, true, '0.50.3');
  const b = clone('second-catchup', SECOND, SECOND_AT, false, '0.50.3');
  const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf-8')).version as string;
  catchUp.__resetProjectCatchUp();
  const r = await catchUp.runProjectCatchUp({
    home: HOME,
    vaults: () => [{ name: 'dc-catchup', path: a }, { name: 'second-catchup', path: b }] as never,
    cli: () => ({ entry: CLI, version, build: `proof-${Date.now()}` }),
    busy: () => null, blocked: () => false, refreshKits: () => {}, onUpdated: () => {},
  });
  const both = [a, b].map((d) => doneEntry(join(d, '_dream_context')));
  check(r.ran && both.every((e) => e && runOf(e.summary)), `catch-up migrated both brains (${r.updated.join(', ') || r.message})`);
  const sl = cli(a, 'sleep', 'start', '--json');
  const snap = cli(a, 'snapshot');
  check(sl.code === 0 && /Memory moved to the new format/.test(snap.out), 'the migration note shows in the snapshot after a sleep start');
}

say(`\n${fail.length === 0 ? 'ALL PASS' : `FAILED ${fail.length}: ${fail.join(' / ')}`}`);
writeFileSync(join(DIR, 'RESULT.md'), `${out.join('\n')}\n`);
process.exit(fail.length === 0 ? 0 : 1);
