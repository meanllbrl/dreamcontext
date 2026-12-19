/**
 * The memory gate's release check (plan hafiza-en-iyi C8, SG7, SG8; criteria 14 and 15), always on
 * throwaway git repos of the fictional acme-shop with a scratch home, never on this repo or the real store.
 *
 * It passes on a matching receipt. It exits 1, naming the command to run, on: a missing receipt, a `fail`
 * verdict, a hash mismatch, an invalid receipt (an extra key, a path in a string), a missing or mismatching
 * private receipt where the store exists, and an uncommitted or untracked edit to a matched file. A shallow
 * clone with no tags answers the same as the full clone. The waiver is printed in red, needs a terminal
 * confirmation locally and is taken from env in a workflow. The mirrored key sets equal schema.ts (drift),
 * both validators agree, package.json wires the check after the build, and the two workflow files run it
 * with no secret and no `${{ }}` inside any run line.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  GATE_COMMAND, KIND_NAMES, PATTERNS, RECEIPT_KEYS, RECEIPT_KIND_KEYS, RECEIPT_REFERENCE_KEYS, WAIVER_ENV,
  checkMemoryGate, isGenuineCi, sanitizeWaiver, validateReceipt, workflowsPublishToNpm,
} from '../../scripts/check-memory-gate.mjs';
import { memoryHash } from '../../scripts/memory-gate-hash.mjs';
import * as schema from '../../scripts/memory-eval/bench/schema';

const ROOT = join(__dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'check-memory-gate.mjs');
const sha256 = (b: string | Buffer): string => createHash('sha256').update(b).digest('hex');

let base: string;
let repo: string;
let home: string;

const gitIn = (dir: string, ...args: string[]): string => execFileSync('git', ['-C', dir, '-c', 'user.email=kerem@example.com', '-c', 'user.name=Kerem Cinar', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { encoding: 'utf-8', env: { PATH: process.env.PATH ?? '', HOME: base } });
const put = (rel: string, text: string, dir = repo): void => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };

const PRIVATE = JSON.stringify({ rows: [{ case: 'c-001', mustArrive: 1 }] });

function receiptFor(dir: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    memoryHash: memoryHash(dir),
    commit: 'a'.repeat(40),
    verdict: 'pass',
    at: '2026-11-21T02:00:00.000Z',
    setSha: 'b'.repeat(64),
    reference: { version: '0.41.23', entrySha: 'c'.repeat(64) },
    digest: sha256(PRIVATE),
    kinds: { all: { cases: 40, mustArrive: 0.72, skillNamed: 0.5, zeroRecall: 0.1, precision: 0.61 }, agenda: { cases: 6, mustArrive: 0.5, skillNamed: null, zeroRecall: 0, precision: null } },
    spendUsd: 3.2,
    ...over,
  };
}
const writeReceipt = (r: unknown, dir = repo): void => put('eval/memory-gate/RECEIPT.json', `${JSON.stringify(r, null, 2)}\n`, dir);
const makeStore = (withPrivate: string | null, hash = memoryHash(repo)): string => {
  const store = join(home, '.dreamcontext', 'eval-frozen', 'bench-202611');
  mkdirSync(join(store, 'receipts'), { recursive: true });
  if (withPrivate !== null) writeFileSync(join(store, 'receipts', `${hash}.json`), withPrivate);
  return store;
};

/** The check with no ambient env (a CI runner's GITHUB_ACTIONS must not leak in) and a scratch home. */
const check = (o: { dir?: string; env?: Record<string, string>; interactive?: boolean; confirm?: (q: string) => Promise<boolean> } = {}) =>
  checkMemoryGate({ repoRoot: o.dir ?? repo, env: o.env ?? {}, home, log: () => {}, interactive: o.interactive ?? false, confirm: o.confirm });

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'memory-gate-check-'));
  repo = join(base, 'acme-shop');
  home = join(base, 'home');
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  gitIn(repo, 'init', '-q');
  put('src/cli/commands/hook.ts', "import { bm25Search } from '../../lib/recall.js';\nexport const x = 1;\n");
  put('src/lib/recall.ts', 'export const bm25Search = () => [];\n');
  put('src/lib/other.ts', 'export const y = 2;\n');
  put('README.md', '# acme-shop\n');
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'init');
  writeReceipt(receiptFor(repo));
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'receipt');
  gitIn(repo, 'tag', 'v1.0.0');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('check-memory-gate: pass and fail (criterion 14)', () => {
  it('passes on a matching receipt with no store on the machine', async () => {
    const r = await check();
    expect(r.code).toBe(0);
    expect(r.lines.join('\n')).toMatch(/memory gate: pass/);
  });

  it('exits 1 with the command to run when the receipt is missing', async () => {
    rmSync(join(repo, 'eval'), { recursive: true });
    const r = await check();
    expect(r.code).toBe(1);
    const out = r.lines.join('\n');
    expect(out).toMatch(/no receipt at eval[\\/]memory-gate[\\/]RECEIPT\.json/);
    expect(out).toContain(GATE_COMMAND);
  });

  it('exits 1 on a fail verdict', async () => {
    writeReceipt(receiptFor(repo, { verdict: 'fail' }));
    const r = await check();
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/verdict is fail/);
    expect(r.lines.join('\n')).toContain(GATE_COMMAND);
  });

  it('exits 1 when the receipt is for another memory hash', async () => {
    writeReceipt(receiptFor(repo, { memoryHash: 'd'.repeat(64) }));
    const r = await check();
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toContain(`this working tree's memory hash is ${memoryHash(repo)}`);
  });

  it('exits 1 on an invalid receipt: an extra key', async () => {
    writeReceipt({ ...receiptFor(repo), vault: 'acme-shop' });
    const r = await check();
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/not a valid receipt: receipt: unknown key "vault"/);
  });

  it('exits 1 on an invalid receipt: a path in a string field', async () => {
    writeReceipt(receiptFor(repo, { commit: '/Users/kerem/projects/acme-shop' }));
    const r = await check();
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/commit \(40 hex\)/);
  });

  it('exits 1 on a receipt that is not JSON', async () => {
    put('eval/memory-gate/RECEIPT.json', '{ not json');
    expect((await check()).code).toBe(1);
  });

  it('where the store exists: exits 1 without the private receipt, 1 on a digest mismatch, 0 on a match', async () => {
    const store = makeStore(null);
    let r = await check();
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/no private receipt receipts\/[0-9a-f]{64}\.json/);
    writeFileSync(join(store, 'receipts', `${memoryHash(repo)}.json`), `${PRIVATE} `);
    r = await check();
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/private receipt's sha256 is [0-9a-f]{64}, the public receipt's digest is/);
    writeFileSync(join(store, 'receipts', `${memoryHash(repo)}.json`), PRIVATE);
    expect((await check()).code).toBe(0);
  });

  it('exits 1 on an uncommitted one-byte edit to a matched file (the hash is of the working tree)', async () => {
    put('src/lib/recall.ts', 'export const bm25Search = () => [ ];\n');
    const r = await check();
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/a memory file changed since the gate ran/);
  });

  it('exits 1 on a new untracked matched file, and still passes after an unmatched edit', async () => {
    put('src/README.md', 'notes\n');
    put('src/lib/other.ts', 'export const y = 3;\n');
    expect((await check()).code).toBe(0);
    put('src/lib/recall-extra.ts', 'export const z = 1;\n');
    expect((await check()).code).toBe(1);
  });

  it('gives the same answers in a shallow clone with no tags', async () => {
    const shallow = join(base, 'shallow');
    execFileSync('git', ['clone', '-q', '--depth', '1', '--no-tags', `file://${repo.replace(/\\/g, '/')}`, shallow], { env: { PATH: process.env.PATH ?? '', HOME: base } });
    expect(gitIn(shallow, 'tag', '--list').trim()).toBe('');
    expect(gitIn(shallow, 'rev-parse', '--is-shallow-repository').trim()).toBe('true');
    expect(memoryHash(shallow)).toBe(memoryHash(repo));
    expect((await check({ dir: shallow })).code).toBe(0);
    expect((await check()).code).toBe(0);
    for (const dir of [repo, shallow]) put('src/lib/recall.ts', 'export const bm25Search = () => [1];\n', dir);
    expect((await check({ dir: shallow })).code).toBe(1);
    expect((await check()).code).toBe(1);
  });

  it('exits 1 when the folder is not a git checkout at all', async () => {
    const bare = join(base, 'not-a-repo');
    mkdirSync(bare);
    expect((await check({ dir: bare })).code).toBe(1);
  });
});

describe('check-memory-gate: the waiver (criterion 14)', () => {
  beforeEach(() => writeReceipt(receiptFor(repo, { verdict: 'fail' })));
  const WORDS = 'Kerem Çınar: ship 0.42.1 without the gate, the exam store is being rebuilt';

  it('locally with no terminal: printed in red, then refused', async () => {
    const r = await check({ env: { [WAIVER_ENV]: WORDS }, interactive: false, confirm: async () => true });
    expect(r.code).toBe(1);
    const out = r.lines.join('\n');
    expect(out).toContain(`\x1b[31mMEMORY GATE WAIVED by the owner's words: "${WORDS}"\x1b[0m`);
    expect(out).toMatch(/needs a typed confirmation in an interactive terminal/);
  });

  it('locally in a terminal: passes only on a typed confirmation', async () => {
    let asked = '';
    const yes = await check({ env: { [WAIVER_ENV]: WORDS }, interactive: true, confirm: async (q) => { asked = q; return true; } });
    expect(yes.code).toBe(0);
    expect(yes.waived).toBe(true);
    expect(asked).toMatch(/Type yes/);
    const no = await check({ env: { [WAIVER_ENV]: WORDS }, interactive: true, confirm: async () => false });
    expect(no.code).toBe(1);
  });

  const CI_ENV = { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '1234567890', GITHUB_WORKFLOW: 'desktop-release', RUNNER_OS: 'Linux' };

  it('in a genuine GitHub workflow run: taken from env, printed with the warning, no confirmation asked', async () => {
    let asked = false;
    const r = await check({ env: { [WAIVER_ENV]: WORDS, ...CI_ENV }, confirm: async () => { asked = true; return false; } });
    expect(r.code).toBe(0);
    expect(r.waived).toBe(true);
    expect(asked).toBe(false);
    expect(r.lines.join('\n')).toContain(WORDS);
    expect(r.lines.some((l) => l.startsWith('::warning::'))).toBe(true);
  });

  it('GITHUB_ACTIONS alone (set in a shell) with no terminal: refused', async () => {
    const r = await check({ env: { [WAIVER_ENV]: WORDS, GITHUB_ACTIONS: 'true' }, interactive: false, confirm: async () => true });
    expect(r.code).toBe(1);
    expect(r.waived).toBe(false);
    expect(r.lines.some((l) => l.startsWith('::warning::'))).toBe(false);
    expect(r.lines.join('\n')).toMatch(/Refused/);
  });

  it('a CI env with any runner variable missing or blank: refused', async () => {
    for (const k of ['GITHUB_RUN_ID', 'GITHUB_WORKFLOW', 'RUNNER_OS']) {
      for (const env of [{ ...CI_ENV, [k]: '' }, Object.fromEntries(Object.entries(CI_ENV).filter(([n]) => n !== k))]) {
        expect((await check({ env: { [WAIVER_ENV]: WORDS, ...env } })).code, k).toBe(1);
      }
    }
  });

  it('under prepublishOnly the CI branch counts only when a workflow here runs npm publish', async () => {
    const env = { [WAIVER_ENV]: WORDS, ...CI_ENV, npm_lifecycle_event: 'prepublishOnly' };
    expect(isGenuineCi(env, repo)).toBe(false);
    expect((await check({ env })).code).toBe(1);
    put('.github/workflows/build.yml', 'on: push\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n');
    expect((await check({ env })).code).toBe(1);
    put('.github/workflows/release.yml', 'on: workflow_dispatch\njobs:\n  p:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm publish --access public\n');
    expect(isGenuineCi(env, repo)).toBe(true);
    expect((await check({ env })).code).toBe(0);
  });

  it("this repo's own workflows run no npm publish, so a faked CI env never passes prepublishOnly here", () => {
    expect(workflowsPublishToNpm(ROOT)).toBe(false);
    expect(isGenuineCi({ ...CI_ENV, npm_lifecycle_event: 'prepublishOnly' }, ROOT)).toBe(false);
    expect(isGenuineCi(CI_ENV, ROOT)).toBe(true);
  });

  it('a blank waiver is no waiver, and a waiver is not needed when the gate passes', async () => {
    expect((await check({ env: { [WAIVER_ENV]: '   ', GITHUB_ACTIONS: 'true' } })).code).toBe(1);
    writeReceipt(receiptFor(repo));
    const r = await check({ env: { [WAIVER_ENV]: WORDS } });
    expect(r.code).toBe(0);
    expect(r.waived).toBe(false);
  });

  it('a waiver cannot restyle the terminal or start a workflow command', () => {
    const s = sanitizeWaiver('ok\n::error::fake\x1b[0m\r\nmore');
    expect(s).not.toMatch(/[\u0000-\u001f]/);
    expect(s.split('\n')).toHaveLength(1);
    expect(sanitizeWaiver('x'.repeat(500)).length).toBeLessThanOrEqual(300);
  });
});

describe('check-memory-gate as a command', () => {
  const run = (dir: string, extra: Record<string, string> = {}) => spawnSync(process.execPath, [SCRIPT, '--root', dir], {
    encoding: 'utf-8',
    input: '',
    env: { PATH: process.env.PATH ?? '', HOME: home, MEMORY_EVAL_HOME: home, ...extra },
    timeout: 30_000,
  });

  it('exits 0 on a match and 1 with the command on a mismatch', () => {
    const ok = run(repo);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toMatch(/memory gate: pass/);
    put('src/lib/recall.ts', 'export const bm25Search = () => [2];\n');
    const bad = run(repo);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain(GATE_COMMAND);
  });

  it('refuses a waiver when stdin is not a terminal', () => {
    put('src/lib/recall.ts', 'export const bm25Search = () => [2];\n');
    const r = run(repo, { [WAIVER_ENV]: 'Kerem Çınar said ship it' });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/Refused/);
  });
});

describe('the receipt validator mirrors schema.ts (SG8 drift)', () => {
  it('has the same closed key sets, kind names and string patterns', () => {
    expect([...RECEIPT_KEYS]).toEqual([...schema.RECEIPT_KEYS]);
    expect([...RECEIPT_REFERENCE_KEYS]).toEqual([...schema.RECEIPT_REFERENCE_KEYS]);
    expect([...RECEIPT_KIND_KEYS]).toEqual([...schema.RECEIPT_KIND_KEYS]);
    expect([...KIND_NAMES]).toEqual([...schema.KIND_NAMES]);
    expect(Object.keys(PATTERNS).sort()).toEqual(Object.keys(schema.PATTERNS).sort());
    for (const k of Object.keys(PATTERNS) as Array<keyof typeof PATTERNS>) expect(PATTERNS[k].source, k).toBe(schema.PATTERNS[k].source);
  });

  it('accepts and refuses exactly what validatePublicReceipt does', () => {
    const good = receiptFor(repo);
    const samples: unknown[] = [
      good,
      { ...good, extra: 1 },
      { ...good, commit: '/Users/kerem/acme-shop' },
      { ...good, at: '21 Nov 2026' },
      { ...good, reference: { version: '0.41.23', entrySha: 'c'.repeat(64), path: '/tmp/x' } },
      { ...good, reference: { version: 'latest', entrySha: 'c'.repeat(64) } },
      { ...good, kinds: { 'acme-shop': { cases: 1, mustArrive: 1, skillNamed: 1, zeroRecall: 0, precision: 1 } } },
      { ...good, kinds: { all: { cases: 1, mustArrive: 1.5, skillNamed: 1, zeroRecall: 0, precision: 1 } } },
      { ...good, kinds: { all: { cases: 1.5, mustArrive: 1, skillNamed: 1, zeroRecall: 0, precision: 1 } } },
      { ...good, kinds: { all: { cases: 1, mustArrive: 1, skillNamed: 1, zeroRecall: 0, precision: 1, note: 'x' } } },
      { ...good, spendUsd: -1 },
      { ...good, verdict: 'waived' },
      (() => { const { digest: _d, ...rest } = good; return rest; })(),
      [],
      null,
    ];
    for (const s of samples) {
      let schemaOk = true;
      try { schema.validatePublicReceipt(s); } catch { schemaOk = false; }
      expect(validateReceipt(s).length === 0, JSON.stringify(s)?.slice(0, 120)).toBe(schemaOk);
    }
    expect(validateReceipt(good)).toEqual([]);
  });
});

describe('the wiring (criterion 15, SG7)', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')) as { scripts: Record<string, string> };
  const wf = (f: string) => parseYaml(readFileSync(join(ROOT, '.github', 'workflows', f), 'utf-8')) as any;
  const allSteps = (doc: any) => Object.entries(doc.jobs).flatMap(([job, j]: [string, any]) => (j.steps ?? []).map((s: any) => ({ job, ...s })));
  const gateSteps = (doc: any) => allSteps(doc).filter((s: any) => typeof s.run === 'string' && s.run.includes('scripts/check-memory-gate.mjs'));

  it('prepublishOnly runs the check after the build, and memory:gate runs it', () => {
    expect(pkg.scripts.prepublishOnly).toBe('node scripts/check-migration-decision.mjs --release && npm run build && node scripts/check-memory-gate.mjs && node scripts/check-load-gate.mjs');
    expect(pkg.scripts['memory:gate']).toBe('node scripts/check-memory-gate.mjs');
  });

  it('ci.yml runs the check on pull requests into main and beta, with no secret and no input', () => {
    const doc = wf('ci.yml');
    const steps = gateSteps(doc);
    expect(steps).toHaveLength(1);
    const job = doc.jobs[steps[0].job];
    expect(job.if).toMatch(/github\.event_name == 'pull_request'/);
    expect(job.if).toMatch(/github\.base_ref == 'main'/);
    expect(job.if).toMatch(/github\.base_ref == 'beta'/);
    expect(JSON.stringify(job)).not.toMatch(/secrets\.|inputs\./);
    expect(steps[0].env).toBeUndefined();
    expect(job.environment).toBeUndefined();
  });

  it('desktop-release.yml runs the check on every run before any build or promote, waiver through env only', () => {
    const doc = wf('desktop-release.yml');
    const steps = gateSteps(doc);
    expect(steps).toHaveLength(1);
    const name = steps[0].job;
    const job = doc.jobs[name];
    expect(job.if).toBeUndefined();
    expect(job.environment).toBeUndefined();
    expect(job.permissions).toEqual({ contents: 'read' });
    expect(JSON.stringify(job)).not.toMatch(/secrets\./);
    expect(steps[0].env).toEqual({ DREAMCONTEXT_MEMORY_GATE_WAIVER: '${{ inputs.memory_gate_waiver }}' });
    expect(doc.on.workflow_dispatch.inputs.memory_gate_waiver).toMatchObject({ type: 'string', required: false, default: '' });
    for (const j of ['build-macos', 'build-windows', 'promote']) expect([doc.jobs[j].needs].flat(), j).toContain(name);
  });

  it('no run line in either workflow interpolates an expression (inputs reach scripts through env)', () => {
    for (const f of ['ci.yml', 'desktop-release.yml']) {
      for (const s of allSteps(wf(f))) if (typeof s.run === 'string') expect(s.run, `${f} ${s.job} ${s.name ?? ''}`).not.toContain('${{');
    }
  });
});
