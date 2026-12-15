/**
 * The replay runner (plan hafiza-en-iyi C5, SG2, SG3, SG4, criterion 11), on a fake clone and a fake
 * hook (a node script standing in for a build's dist): every hook starts with hookEnv() and the shim
 * first on PATH; warming prompts run with no booking (the shim refuses their model calls); the measured
 * turn is booked and settled; the same stub answer gives the same `Delivered` twice; every row carries
 * the build's identity; a clone outside the store or in the live registry is refused; the recall key
 * never lands on disk; buildOf refuses a dirty or untracked matched file and stamps commit and memory
 * hash; installedBuild stops when its entry sha changes; the gate writes both receipts. Fictional cast
 * only (acme-shop). No model, no network.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpendGuard, ledgerTotal, mkdir0700, sha256 } from '../../scripts/memory-eval/lib.js';
import { RefusedPath } from '../../scripts/memory-eval/bench/paths.js';
import { buildIdentity, sealCase, validatePublicReceipt, writeCases, type Case, type Clone, type TreeBuild } from '../../scripts/memory-eval/bench/schema.js';
import {
  BuildRefused, InstalledChanged, ReplayLocked, assertInstalledUnchanged, buildOf, entryShaOf, gateHash, installedBuild, lockPath,
  JournalBuildChanged, NoPinnedBuild, buildFromArg, carryWhenLines, cleanupLive, freezeWhenLines, frozenWhenLinesDir, frozenWhenVaults, whenLinesShaOf, WhenLinesUnregistered, type ReplayRow, pinPackage, pinnedBuild, readJournal, relocate, replay, replayRuns, rulesStoreAsOf, runHook, sweepLeftovers, topicOf, type ReplayOptions,
} from '../../scripts/memory-eval/bench/replay.js';
import { SURFACE_PROFILES, UnknownProfile, surfaceProfile, validateProfiles } from '../../scripts/memory-eval/bench/surface-env.js';
import { WhenLinesNotFrozen, freezeGateSlice, runGate } from '../../scripts/memory-eval/bench/gate.js';
import { writeBaseline } from '../../scripts/memory-eval/bench/compare.js';
import { vaultIdOf } from '../../src/lib/when-lines.js';

const SECRET = 'sk-or-v1-acme-test-0000SECRET';
const AT = '2026-11-18T09:30:00.000Z';

let root: string;
let store: string;
let cloneDir: string;
let fakeClaude: string;
let envOut: string;

/** A build folder `<root>/dist/index.js` whose hook behaves like the prompt hook, deterministic. */
function fakeBuild(name: string, version = '0.0.1'): TreeBuild {
  const broot = join(root, 'builds', name);
  mkdirSync(join(broot, 'dist'), { recursive: true });
  writeFileSync(join(broot, 'package.json'), JSON.stringify({ name: 'dreamcontext', version, type: 'module' }));
  writeFileSync(join(broot, 'dist', 'index.js'), `
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
const event = process.argv[3];
const input = JSON.parse(readFileSync(0, 'utf-8'));
const first = (process.env.PATH || '').split(':')[0];
const isExec = (p) => { try { const st = statSync(p); return st.isFile() && (st.mode & 0o111) !== 0; } catch { return false; } };
// What the hook sees AT ITS START (the run folder is gone once replay returns).
const atStart = { claudeOnPath: isExec(join(first, 'claude')), npmOnPath: isExec(join(first, 'npm')), shimConfig: !!process.env.MEMORY_BENCH_SHIM_CONFIG && existsSync(process.env.MEMORY_BENCH_SHIM_CONFIG) };
if (process.env.BENCH_FAKE_ENV_OUT) appendFileSync(process.env.BENCH_FAKE_ENV_OUT, JSON.stringify({ event, cwd: process.cwd(), env: process.env, atStart }) + '\\n');
// An old build upgrades itself unless the switch is off (build A's path, plan r3).
if (process.env.DREAMCONTEXT_AUTO_UPGRADE !== '0') spawnSync('npm', ['install', '-g', 'dreamcontext@latest']);
if (event === 'session-start') { console.log('[session start]'); process.exit(0); }
console.log('[dispatch line]');
const judgePrompt = 'pick\\n<candidate id="c1">\\npath: knowledge/checkout.md\\n</candidate>\\nturn: ' + input.prompt;
const r = spawnSync('claude', ['-p', '--model', 'claude-haiku-5-5', '--output-format', 'json', '--strict-mcp-config', '--tools', ''], { input: judgePrompt, encoding: 'utf-8' });
let picked = false;
try { picked = JSON.parse(r.stdout).result === 'pick-checkout'; } catch {}
console.error(JSON.stringify({ judged: r.status === 0 ? 'picked' : 'judge_failed', picked: picked ? 1 : 0 }));
if (picked) { console.log(''); console.log('— Memory recall (judged, top 1) —'); console.log('  [knowledge] knowledge/checkout.md  (1k chars)'); }
`);
  writeFileSync(join(broot, 'dist', 'cli.js'), `// bundle of ${name}\n`);
  return { id: `tree-${name}`, dist: join(broot, 'dist', 'index.js'), commit: sha256(name).slice(0, 40), memoryHash: sha256(`hash-${name}`) };
}

function mkCase(o: Partial<Case> = {}): Case {
  const { sha: _s, ...rest } = {
    id: 'acme-case-1', half: 'train' as const, vault: 'acme-shop', host: 'claude' as const, surface: 'owner' as const, at: AT,
    session: '8a7b6c5d-4e3f-4210-9a8b-7c6d5e4f3a2b', turnIndex: 1,
    raw: '[About task checkout-flow]\n\nhow does the checkout work',
    prior: [{ text: 'hello there, the acme storefront again', at: '2026-11-18T09:20:00.000Z', start: true }],
    env: 'chat', kinds: ['task-ref' as const],
    expect: { files: [{ rel: 'knowledge/checkout.md', vault: 'acme-shop', grade: 2 as const, source: 'trace' as const, state: 'exact' as const, deliveredLive: false }], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } },
    evidence: [{ source: 'trace' as const, kind: 'read', ref: 'synthetic' }], headline: true, sha: '',
    ...o,
  };
  return sealCase(rest);
}

const guard = (): SpendGuard => {
  const g = new SpendGuard({ script: 'test', capUsd: 1, ledger: join(store, 'spend.jsonl'), confirm: true, log: () => {} });
  g.announce(4, 0.001, 0.05, 'fake judge calls');
  return g;
};

const opts = (g: SpendGuard, extra: Partial<ReplayOptions> = {}): ReplayOptions => ({
  guard: g, store, live: [], cloudConsent: () => null, models: null, meRules: null, whenLines: false, realClaude: fakeClaude, freeBytes: () => 1e12, ...extra,
});

const clone = (): Clone => ({ dir: cloneDir, repoDir: null, label: 'exact' });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'memory-bench-replay-test-')));
  store = mkdir0700(join(root, 'store'));
  cloneDir = join(store, 'clones', 'acme-case-1');
  mkdirSync(join(cloneDir, '_dream_context', 'knowledge'), { recursive: true });
  writeFileSync(join(cloneDir, '_dream_context', 'knowledge', 'checkout.md'), '---\nname: Checkout flow\n---\n\nThe checkout has three steps.\n');
  fakeClaude = join(root, 'real-claude');
  writeFileSync(fakeClaude, `#!${process.execPath}\nlet s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({type:'result',result:'pick-checkout',total_cost_usd:0.001,usage:{input_tokens:50,output_tokens:5},is_error:false})+'\\n');});\n`);
  chmodSync(fakeClaude, 0o755);
  envOut = join(root, 'env.jsonl');
  process.env.BENCH_FAKE_ENV_OUT = envOut;
});
afterEach(() => {
  delete process.env.BENCH_FAKE_ENV_OUT;
  rmSync(root, { recursive: true, force: true });
});

const stable = (d: unknown): unknown => { const { ms: _m, judgeMs: _j, ...rest } = d as Record<string, unknown>; return rest; };

describe('replay', () => {
  it('gives the same Delivered twice when the stub answers the same, and stamps the build identity', async () => {
    const b = fakeBuild('acme01');
    const g = guard();
    const r0 = await replay(b, mkCase(), 0, clone(), opts(g));
    const r1 = await replay(b, mkCase(), 1, clone(), opts(g));
    expect(r0.problem, r0.problem ?? '').toBeNull();
    expect(r0.delivered!.files).toEqual([{ rel: 'knowledge/checkout.md', vault: 'acme-shop', form: 'full' }]);
    expect(r0.delivered!.judged).toBe('picked');
    expect(r0.delivered!.candidates).toEqual(['knowledge/checkout.md']);
    expect(r0.delivered!.modelCalls).toBe(1);
    expect(stable(r1.delivered)).toEqual(stable(r0.delivered));
    expect(r0.identity).toBe(buildIdentity(b));
    expect(r0.build).toBe(b.id);
    expect([r0.run, r1.run]).toEqual([0, 1]);
  });

  it('warming prompts run with no booking: the shim refuses their model call; the turn is booked and settled', async () => {
    const b = fakeBuild('acme02');
    const r = await replay(b, mkCase(), 0, clone(), opts(guard()));
    expect(r.refusedCalls).toBe(1);
    expect(r.shimCalls).toBe(1);
    expect(r.usd).toBeCloseTo(0.001);
    expect(ledgerTotal(join(store, 'spend.jsonl'))).toEqual({ spent: 0.001, open: 0, total: 0.001 });
    // The judge prompts stay in the store only.
    const kept = join(store, 'results', 'shim', b.id);
    expect(readdirSync(kept).length).toBe(1);
  });

  it('every hook runs under hookEnv: scratch HOME, shim-first PATH, the switches, the surface profile; npm never called', async () => {
    const b = fakeBuild('acme03');
    const r = await replay(b, mkCase(), 0, clone(), opts(guard()));
    expect(r.npmCalls).toBe(0);
    const runs = readFileSync(envOut, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string; cwd: string; env: Record<string, string>; atStart: { claudeOnPath: boolean; npmOnPath: boolean; shimConfig: boolean } });
    expect(runs.map((x) => x.event)).toEqual(['session-start', 'user-prompt-submit', 'user-prompt-submit']);
    for (const x of runs) {
      expect(x.env.HOME.startsWith(realpathSync(store))).toBe(true);
      expect(x.env.PATH.split(':')[0]!.endsWith('/bin')).toBe(true);
      // Checked by the hook itself at its start: the run folder is removed once replay returns.
      expect(x.atStart, x.event).toEqual({ claudeOnPath: true, npmOnPath: true, shimConfig: true });
      for (const k of ['DREAMCONTEXT_VERSION_CHECK', 'DREAMCONTEXT_AUTO_UPGRADE', 'DREAMCONTEXT_RECALL_VIA_SERVER', 'DREAMCONTEXT_BRAIN_SYNC']) expect(x.env[k], k).toBe('0');
      expect(x.env.DREAMCONTEXT_CHAT_TAB).toBe('1');
      expect(x.env.DREAMCONTEXT_SERVER_PID).toBe(String(process.pid));
      expect(x.env.CLAUDECODE).toBeUndefined();
      expect([store, realpathSync(store)].some((s) => x.cwd.startsWith(s))).toBe(true);
    }
  });

  it('refuses a clone outside the store and a clone in the live registry (SG2)', async () => {
    const b = fakeBuild('acme04');
    const outside = join(root, 'outside');
    mkdirSync(join(outside, '_dream_context'), { recursive: true });
    await expect(replay(b, mkCase(), 0, { dir: outside, repoDir: null, label: null }, opts(guard()))).rejects.toThrow(RefusedPath);
    await expect(replay(b, mkCase(), 0, clone(), opts(guard(), { live: [cloneDir] }))).rejects.toThrow(RefusedPath);
  });

  it('the recall key travels in the hook env only: nothing under the store holds it (SG4)', async () => {
    const b = fakeBuild('acme05');
    let granted = 0;
    const r = await replay(b, mkCase(), 0, clone(), opts(guard(), {
      keepCopy: true, cloudConsent: () => ({ tier: 'cloud-index', rerankModel: null }), grant: async () => { granted++; },
      keyEnv: () => ({ DREAMCONTEXT_RECALL_OPENROUTER_KEY: SECRET }),
    }));
    expect(r.problem).toBeNull();
    expect(granted).toBe(1);
    expect(readFileSync(envOut, 'utf-8')).toContain(SECRET); // the hook had it
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.isFile() ? [join(d, e.name)] : []));
    const leaks = walk(store).filter((f) => statSync(f).size < 4 << 20 && readFileSync(f).includes(SECRET));
    expect(leaks).toEqual([]);
  });

  it('a vault the owner never consented for gets no grant and no key', async () => {
    const b = fakeBuild('acme06');
    let granted = 0;
    await replay(b, mkCase(), 0, clone(), opts(guard(), { grant: async () => { granted++; }, keyEnv: () => ({ DREAMCONTEXT_RECALL_OPENROUTER_KEY: SECRET }) }));
    expect(granted).toBe(0);
    expect(readFileSync(envOut, 'utf-8')).not.toContain(SECRET);
  });

  it('a long-session case replays its priors with real delivery and keeps what each delivered', async () => {
    const b = fakeBuild('acme07');
    const r = await replay(b, mkCase({ kinds: ['long-session'] }), 0, clone(), opts(guard()));
    expect(r.refusedCalls).toBe(0);
    expect(r.prior).toHaveLength(1);
    expect(r.prior![0]!.files.map((f) => f.rel)).toEqual(['knowledge/checkout.md']);
  });

  it('--book-priors: a prior prompt books its judge call as live runs it (nothing refused), and only a long-session case keeps what it delivered', async () => {
    const b = fakeBuild('acme07b');
    const r = await replay(b, mkCase(), 0, clone(), opts(guard(), { bookPriors: true }));
    expect(r.refusedCalls).toBe(0);
    expect(r.prior).toBeNull();
    expect(r.priorProblems).toBeUndefined();
    // What the prior delivered is in the context the measured turn meets.
    expect(r.priorFiles).toEqual([expect.stringMatching(/:knowledge\/checkout\.md$/)]);
    expect(r.shimCalls).toBe(1);
    expect(r.usd).toBeCloseTo(0.002);
    expect(ledgerTotal(join(store, 'spend.jsonl'))).toEqual({ spent: 0.002, open: 0, total: 0.002 });
  });

  it('an unknown surface profile is a problem row, never a guess', async () => {
    const r = await replay(fakeBuild('acme08'), mkCase({ env: 'no-such-surface' }), 0, clone(), opts(guard()));
    expect(r.problem).toMatch(/unknown surface profile/);
    expect(r.delivered).toBeNull();
  });

  it('a hook that exits non-zero is a problem row', async () => {
    const b = fakeBuild('acme09');
    writeFileSync(b.dist, 'process.exit(3);\n');
    const r = await replay(b, mkCase(), 0, clone(), opts(guard()));
    expect(r.problem).toMatch(/hook exit 3/);
  });

  it('a stand-in repo is copied and its link record points at the copy', async () => {
    const repo = join(store, 'clones', 'acme-case-1.repo');
    mkdirSync(join(repo, '.claude', 'skills', 'checkout'), { recursive: true });
    writeFileSync(join(repo, '.dreamcontext-link.json'), JSON.stringify({ brain: cloneDir }));
    const r = await replay(fakeBuild('acme10'), mkCase(), 0, { dir: cloneDir, repoDir: repo, label: 'exact' }, opts(guard()));
    expect(r.problem).toBeNull();
    const cwd = (JSON.parse(readFileSync(envOut, 'utf-8').split('\n')[0]!) as { cwd: string }).cwd;
    expect(cwd.endsWith('/repo')).toBe(true);
    expect(readFileSync(join(repo, '.dreamcontext-link.json'), 'utf-8')).toContain(cloneDir); // the original is untouched
  });

  it('a stand-in repo inside the clone stays inside the brain copy, so the hook walks up to the brain', async () => {
    const repo = join(cloneDir, 'repos', 'acme-web');
    mkdirSync(join(repo, '.claude', 'skills', 'checkout'), { recursive: true });
    writeFileSync(join(repo, '.dreamcontext-link.json'), JSON.stringify({ brain: join(cloneDir, '_dream_context') }));
    const r = await replay(fakeBuild('acme14'), mkCase(), 0, { dir: cloneDir, repoDir: repo, label: 'exact' }, opts(guard(), { keepCopy: true }));
    expect(r.problem).toBeNull();
    const cwd = (JSON.parse(readFileSync(envOut, 'utf-8').split('\n')[0]!) as { cwd: string }).cwd;
    expect(cwd.endsWith('/brain/repos/acme-web')).toBe(true);
    expect(existsSync(join(cwd, '..', '..', '_dream_context'))).toBe(true);
    expect(readFileSync(join(cwd, '.dreamcontext-link.json'), 'utf-8')).not.toContain(cloneDir);
  });

  it('replayRuns interleaves builds and releases the replay lock', async () => {
    const a = fakeBuild('acme11');
    const b = fakeBuild('acme12');
    const rows = await replayRuns({ builds: [a, b], cases: [mkCase(), mkCase({ id: 'acme-case-2' })], runs: 1, guard: guard(), store, parallel: 2, cloneOf: async () => clone(), options: { live: [], cloudConsent: () => null, models: null, realClaude: fakeClaude, freeBytes: () => 1e12 }, log: () => {} });
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((r) => r.identity))).toEqual(new Set([buildIdentity(a), buildIdentity(b)]));
    expect(existsSync(lockPath(store))).toBe(false);
  });

  it('replayRuns journals each row, resumes past the rows it holds, and drops a store clone once its case is done', async () => {
    const a = fakeBuild('acme13');
    const journal = join(store, 'results', 'acme-resume', 'rows.partial.jsonl');
    const o = { live: [], cloudConsent: () => null, models: null, realClaude: fakeClaude, freeBytes: () => 1e12 };
    // A store clone per case, as turnClone makes them.
    const made: string[] = [];
    const storeClone = async (c: Case): Promise<Clone> => {
      const d = join(store, 'clones', `made-${c.id}`);
      rmSync(d, { recursive: true, force: true });
      cpSync(cloneDir, d, { recursive: true });
      made.push(c.id);
      return { dir: d, repoDir: null, label: 'exact' };
    };
    const cases = [mkCase(), mkCase({ id: 'acme-case-2' })];
    const first = await replayRuns({ builds: [a], cases: cases.slice(0, 1), runs: 2, guard: guard(), store, parallel: 1, cloneOf: storeClone, dropClones: true, journal, options: o, log: () => {} });
    expect(first).toHaveLength(2);
    expect(readFileSync(journal, 'utf-8').trim().split('\n')).toHaveLength(2);
    expect(existsSync(join(store, 'clones', `made-${cases[0]!.id}`))).toBe(false);
    // A torn last line (a stop mid-write) is replayed, never trusted.
    writeFileSync(journal, readFileSync(journal, 'utf-8') + '{"caseId":"acme-case-2"');
    const again = await replayRuns({ builds: [a], cases, runs: 2, guard: guard(), store, parallel: 1, cloneOf: storeClone, dropClones: true, journal, options: o, log: () => {} });
    expect(again).toHaveLength(4);
    expect(made).toEqual([cases[0]!.id, 'acme-case-2']); // the done case is not cloned again
    expect(new Set(again.map((r) => `${r.caseId}.r${r.run}`))).toEqual(new Set([`${cases[0]!.id}.r0`, `${cases[0]!.id}.r1`, 'acme-case-2.r0', 'acme-case-2.r1']));
    expect(existsSync(join(store, 'clones', 'made-acme-case-2'))).toBe(false);
  });

  it('replayRuns sweeps a dead run\'s copies and store clones at its start, and a live run copy is registered for exit cleanup', async () => {
    const a = fakeBuild('acme16');
    const o = { live: [], models: null, realClaude: fakeClaude, freeBytes: () => 1e12 };
    // Leftovers of a run killed with SIGKILL: a run copy and a store clone.
    const deadRun = join(store, 'scratch', 'runs', 'acme-case-9.dead.r0.claude.abcdef');
    const deadClone = join(store, 'clones', 'acme-case-9');
    mkdirSync(join(deadRun, 'brain'), { recursive: true });
    mkdirSync(deadClone, { recursive: true });
    // A keepCopy copy is kept on purpose: the sweep leaves it.
    const kept = join(store, 'scratch', 'runs', 'acme-case-1.kept.r0.claude.123456');
    mkdirSync(kept, { recursive: true });
    writeFileSync(join(kept, '.keep'), '');
    const storeClone = async (c: Case): Promise<Clone> => {
      const d = join(store, 'clones', `made-${c.id}`);
      cpSync(cloneDir, d, { recursive: true });
      return { dir: d, repoDir: null, label: 'exact' };
    };
    // cloneOf given: clones/ is not the run's own, so only scratch/runs is swept.
    await replayRuns({ builds: [a], cases: [mkCase()], runs: 1, guard: guard(), store, parallel: 1, cloneOf: storeClone, dropClones: true, options: { ...o, cloudConsent: () => null }, log: () => {} });
    expect(existsSync(deadRun)).toBe(false);
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(deadClone)).toBe(true);
    // The run's own clones (no cloneOf): every clone in clones/ is a dead run's.
    expect(sweepLeftovers(store, { clones: true })).toBeGreaterThan(0);
    expect(existsSync(deadClone)).toBe(false);
  });

  it('a run copy and a store clone are registered while they live: the exit and signal cleanup deletes them', async () => {
    const a = fakeBuild('acme17');
    const made = join(store, 'clones', 'made-live');
    let seen: { runs: string[]; clone: boolean } | null = null;
    const o = {
      live: [], models: null, realClaude: fakeClaude, freeBytes: () => 1e12,
      cloudConsent: () => ({ tier: 'cloud-index' as const, rerankModel: null }),
      // Runs mid-replay, with the run copy made: stands in for the process dying here.
      grant: async () => { cleanupLive(); seen = { runs: readdirSync(join(store, 'scratch', 'runs')), clone: existsSync(made) }; },
    };
    const cloneOf = async (): Promise<Clone> => { cpSync(cloneDir, made, { recursive: true }); return { dir: made, repoDir: null, label: 'exact' }; };
    await replayRuns({ builds: [a], cases: [mkCase()], runs: 1, guard: guard(), store, parallel: 1, cloneOf, dropClones: true, options: o, log: () => {} });
    expect(seen).toEqual({ runs: [], clone: false });
    expect(existsSync(lockPath(store))).toBe(false);
  });

  it('a replay process killed with SIGTERM leaves no run copy behind', async () => {
    const child = join(root, 'child.ts');
    const dir = join(store, 'scratch', 'runs', 'acme-killed');
    writeFileSync(child, [
      `import { mkdirSync, writeFileSync } from 'node:fs';`,
      `import { acquireReplayLock, trackTemp } from ${JSON.stringify(join(process.cwd(), 'scripts/memory-eval/bench/replay.ts'))};`,
      `acquireReplayLock(${JSON.stringify(store)});`,
      `mkdirSync(${JSON.stringify(dir)}, { recursive: true });`,
      `trackTemp(${JSON.stringify(dir)});`,
      `writeFileSync(${JSON.stringify(join(root, 'ready'))}, '1');`,
      `setInterval(() => {}, 1000);`,
    ].join('\n'));
    const { spawn } = await import('node:child_process');
    const p = spawn(join(process.cwd(), 'node_modules', '.bin', 'vite-node'), [child], { stdio: 'ignore' });
    for (let i = 0; i < 300 && !existsSync(join(root, 'ready')); i++) await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(lockPath(store))).toBe(true);
    const code = await new Promise<number | null>((res) => { p.on('exit', (c) => res(c)); p.kill('SIGTERM'); });
    expect(code).toBe(128 + 15);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(lockPath(store))).toBe(false);
  }, 60_000);

  it('replayRuns refuses to resume a journal whose rows came from another build of the same id', async () => {
    const a = fakeBuild('acme15');
    const journal = join(store, 'results', 'acme-reinstalled', 'rows.partial.jsonl');
    const o = { live: [], cloudConsent: () => null, models: null, realClaude: fakeClaude, freeBytes: () => 1e12 };
    await replayRuns({ builds: [a], cases: [mkCase()], runs: 1, guard: guard(), store, parallel: 1, cloneOf: async () => clone(), journal, options: o, log: () => {} });
    const reinstalled = { ...a, memoryHash: 'f'.repeat(64) } as typeof a;
    await expect(replayRuns({ builds: [reinstalled], cases: [mkCase(), mkCase({ id: 'acme-case-2' })], runs: 1, guard: guard(), store, parallel: 1, cloneOf: async () => clone(), journal, options: o, log: () => {} }))
      .rejects.toThrow(JournalBuildChanged);
    expect(existsSync(lockPath(store))).toBe(false);
    expect(readFileSync(journal, 'utf-8').trim().split('\n')).toHaveLength(1);
  });
});

describe('runHook', () => {
  it('refuses to start a hook whose first PATH folder holds no shim and recording npm', async () => {
    const b = fakeBuild('acme30');
    const empty = join(root, 'empty-bin');
    mkdirSync(empty);
    await expect(runHook(b.dist, 'user-prompt-submit', { prompt: 'x' }, { cwd: root, env: { PATH: `${empty}:/usr/bin:/bin` }, shape: 'claude' })).rejects.toThrow(/holds no installed claude shim/);
  });
});

describe('topicOf', () => {
  it('takes an agenda or reply header line, a task slug; a card header has none', () => {
    expect(topicOf('[About agenda line note=n1 section=now]\nline: "Launch video for acme  storefront opening day"\n\nlet us start')).toBe('Launch video for acme storefront opening');
    expect(topicOf('[Reply to message ref=abc123 from=super]\nquote: "the checkout copy"\n\nok')).toBe('the checkout copy');
    expect(topicOf('[About task checkout-flow-redesign]\n\nnext step?')).toBe('checkout flow redesign');
    expect(topicOf('[About card @card:q1]\n\nyes')).toBeNull();
    expect(topicOf('how does the checkout work')).toBeNull();
  });
});

describe('relocate', () => {
  it('rewrites the original clone path in small top files, never inside skills', () => {
    const d = join(root, 'repo');
    mkdirSync(join(d, '.claude', 'skills', 'x'), { recursive: true });
    writeFileSync(join(d, 'link.json'), '{"brain":"/old/clone"}');
    writeFileSync(join(d, '.claude', 'skills', 'x', 'SKILL.md'), 'mentions /old/clone');
    expect(relocate(d, '/old/clone', '/new/copy')).toBe(1);
    expect(readFileSync(join(d, 'link.json'), 'utf-8')).toBe('{"brain":"/new/copy"}');
    expect(readFileSync(join(d, '.claude', 'skills', 'x', 'SKILL.md'), 'utf-8')).toBe('mentions /old/clone');
  });
});

describe('surface profiles', () => {
  it('no row names a reserved key or a spawn marker; a row that does is refused', () => {
    expect(() => validateProfiles()).not.toThrow();
    for (const bad of ['PATH', 'HOME', 'DREAMCONTEXT_VERSION_CHECK', 'DREAMCONTEXT_RECALL_JUDGE_BIN', 'DREAMCONTEXT_SPAWNED']) {
      expect(() => validateProfiles({ bad: { vars: { [bad]: 'x' }, sources: { [bad]: 'x' }, note: '' } }), bad).toThrow();
    }
    expect(surfaceProfile('super').DREAMCONTEXT_TEAM_ROUTE).toBe('super');
    expect(surfaceProfile('owner')).toEqual(SURFACE_PROFILES.chat!.vars);
    expect(() => surfaceProfile('nowhere')).toThrow(UnknownProfile);
  });
});

describe('installedBuild', () => {
  it('reads the package, and a change of its entry sha stops the run', async () => {
    const g = join(root, 'global');
    mkdirSync(join(g, 'dreamcontext', 'dist'), { recursive: true });
    const src = fakeBuild('acme13');
    writeFileSync(join(g, 'dreamcontext', 'package.json'), JSON.stringify({ name: 'dreamcontext', version: '0.41.23', type: 'module' }));
    writeFileSync(join(g, 'dreamcontext', 'dist', 'index.js'), readFileSync(src.dist));
    writeFileSync(join(g, 'dreamcontext', 'dist', 'cli.js'), '// bundle\n');
    const b = installedBuild({ globalRoot: g });
    expect(b.version).toBe('0.41.23');
    expect(b.entrySha).toBe(entryShaOf(join(g, 'dreamcontext')));
    expect(b.entrySha).toMatch(/^[0-9a-f]{64}$/);
    expect(() => assertInstalledUnchanged(b)).not.toThrow();
    const ok = await replay(b, mkCase(), 0, clone(), opts(guard()));
    expect(ok.identity).toBe(`installed:${b.entrySha}`);
    writeFileSync(join(g, 'dreamcontext', 'dist', 'cli.js'), '// upgraded bundle\n');
    expect(() => assertInstalledUnchanged(b)).toThrow(InstalledChanged);
    await expect(replay(b, mkCase(), 0, clone(), opts(guard()))).rejects.toThrow(InstalledChanged);
  });
});

describe('pinned B', () => {
  // A fake `npm i -g --prefix`: unpacks nothing, writes the package the tarball names.
  const fakeInstall = (calls: string[]) => (prefix: string, tarball: string) => {
    calls.push(tarball);
    const pkg = join(prefix, 'lib', 'node_modules', 'dreamcontext');
    mkdirSync(join(pkg, 'dist'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'dreamcontext', version: '0.41.23', type: 'module' }));
    writeFileSync(join(pkg, 'dist', 'index.js'), readFileSync(fakeBuild('acme14').dist));
    writeFileSync(join(pkg, 'dist', 'cli.js'), readFileSync(tarball));
    return { status: 0, stderr: '' };
  };

  it('installed means the store\'s pinned copy, never the global install, and no pin refuses', async () => {
    expect(() => pinnedBuild(store)).toThrow(NoPinnedBuild);
    await expect(buildFromArg('installed', store)).rejects.toThrow(NoPinnedBuild);
    const tgz = join(root, 'dreamcontext-0.41.23.tgz');
    writeFileSync(tgz, 'acme tarball one');
    const calls: string[] = [];
    const b = pinPackage(store, tgz, { install: fakeInstall(calls) });
    expect(b.root.startsWith(join(store, 'pinned'))).toBe(true);
    expect(b.id).toBe('installed-0.41.23');
    const again = await buildFromArg('installed', store);
    expect(again.dist).toBe(b.dist);
    expect(buildIdentity(again)).toBe(buildIdentity(b));
    pinPackage(store, tgz, { install: fakeInstall(calls) });
    expect(calls).toHaveLength(1);
    const ok = await replay(b, mkCase(), 0, clone(), opts(guard()));
    expect(ok.identity).toBe(`installed:${b.entrySha}`);
  });

  it('a second tarball becomes the pin with its own identity; a failed install leaves no pin behind', () => {
    const one = join(root, 'one.tgz'); writeFileSync(one, 'acme tarball one');
    const two = join(root, 'two.tgz'); writeFileSync(two, 'acme tarball two');
    const a = pinPackage(store, one, { install: fakeInstall([]) });
    const b = pinPackage(store, two, { install: fakeInstall([]) });
    expect(buildIdentity(b)).not.toBe(buildIdentity(a));
    expect(pinnedBuild(store).dist).toBe(b.dist);
    const bad = join(root, 'bad.tgz'); writeFileSync(bad, 'acme broken');
    expect(() => pinPackage(store, bad, { install: () => ({ status: 1, stderr: 'E404' }) })).toThrow(/E404/);
    expect(pinnedBuild(store).dist).toBe(b.dist);
  });
});

describe('buildOf', () => {
  const gitc = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' }).trim();
  let repo: string;
  beforeEach(() => {
    repo = join(root, 'acme-repo');
    mkdirSync(join(repo, 'src', 'lib'), { recursive: true });
    writeFileSync(join(repo, 'src', 'lib', 'recall.ts'), 'export const x = 1;\n');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'dreamcontext', version: '0.0.1' }));
    writeFileSync(join(repo, '.gitignore'), 'dist/\nnode_modules\n');
    gitc(root, 'init', '-q', repo);
    gitc(repo, 'config', 'user.email', 'kerem@example.com');
    gitc(repo, 'config', 'user.name', 'Kerem Çınar');
    gitc(repo, 'add', '-A');
    gitc(repo, 'commit', '-q', '-m', 'acme');
  });
  const fakeBuildCmd = (d: string): void => { mkdirSync(join(d, 'dist'), { recursive: true }); writeFileSync(join(d, 'dist', 'index.js'), 'console.log("acme")\n'); };

  it('builds HEAD in its own folder and stamps commit and memory hash', async () => {
    const b = await buildOf(repo, { root: join(root, 'builds'), store, freeBytes: () => 1e12, buildCommand: fakeBuildCmd, log: () => {} });
    expect(b.commit).toBe(gitc(repo, 'rev-parse', 'HEAD'));
    expect(b.memoryHash).toBe((await gateHash()).memoryHash(repo));
    expect(existsSync(b.dist)).toBe(true);
    expect(b.dist.startsWith(join(root, 'builds', b.commit))).toBe(true);
    // A second call reuses the stamped build.
    let rebuilt = false;
    await buildOf(repo, { root: join(root, 'builds'), store, freeBytes: () => 1e12, buildCommand: () => { rebuilt = true; }, log: () => {} });
    expect(rebuilt).toBe(false);
  });

  it('refuses a dirty matched file and an untracked matched file', async () => {
    writeFileSync(join(repo, 'src', 'lib', 'recall.ts'), 'export const x = 2;\n');
    await expect(buildOf(repo, { root: join(root, 'builds'), store, freeBytes: () => 1e12, buildCommand: fakeBuildCmd, log: () => {} })).rejects.toThrow(BuildRefused);
    gitc(repo, 'checkout', '--', 'src/lib/recall.ts');
    writeFileSync(join(repo, 'src', 'lib', 'recall-new.ts'), 'export {};\n');
    await expect(buildOf(repo, { root: join(root, 'builds'), store, freeBytes: () => 1e12, buildCommand: fakeBuildCmd, log: () => {} })).rejects.toThrow(BuildRefused);
  });

  it('never builds while a replay runs', async () => {
    writeFileSync(lockPath(store), JSON.stringify({ pid: process.pid, at: AT }));
    await expect(buildOf(repo, { root: join(root, 'builds'), store, freeBytes: () => 1e12, buildCommand: fakeBuildCmd, log: () => {} })).rejects.toThrow(ReplayLocked);
  });
});

/** Freezes the exam's needed-when lines for acme-shop (registered, no store), as the gate requires. */
function freezeAcme(store: string): void {
  const home = join(root, 'freeze-home');
  const live = join(root, 'projects', 'acme-shop-live');
  mkdirSync(join(live, '_dream_context'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme-shop', path: live }] }));
  freezeWhenLines(frozenWhenLinesDir(store), ['acme-shop'], { home });
}

describe('runGate', () => {
  it('runs the frozen train slice on both builds, interleaved, and writes both receipts bound to the candidate', async () => {
    const cand = fakeBuild('acme20', '0.41.24');
    const ref = fakeBuild('acme21', '0.41.23');
    writeCases(store, [mkCase(), mkCase({ id: 'acme-case-2' })]);
    freezeGateSlice(store, ['acme-case-1', 'acme-case-2'], { perCaseMs: 8000, parallel: 2 });
    writeBaseline(store, { version: 1, at: AT, setSha: sha256('set'), reference: { build: ref.id, identity: buildIdentity(ref), version: '0.41.23', entrySha: sha256('e') }, spread: {}, spreadRuns: 3, rows: [], notes: {} });
    const pub = join(root, 'RECEIPT.json');
    // Not frozen yet: refused before any spend.
    await expect(runGate({ candidate: 'unused', confirm: true, store, publicPath: pub, builds: { candidate: cand, reference: ref }, log: () => {} })).rejects.toThrow(WhenLinesNotFrozen);
    expect(existsSync(pub)).toBe(false);
    // A freeze that does not cover the slice's vault is refused too.
    freezeWhenLines(frozenWhenLinesDir(store), [], { home: join(root, 'nohome') });
    await expect(runGate({ candidate: 'unused', confirm: true, store, publicPath: pub, builds: { candidate: cand, reference: ref }, log: () => {} })).rejects.toThrow(/does not cover the slice vault\(s\) acme-shop/);
    freezeAcme(store);
    const r = await runGate({
      candidate: 'unused', confirm: true, store, publicPath: pub, runs: 2, parallel: 2, builds: { candidate: cand, reference: ref },
      cloneOf: async () => clone(), replayOptions: { live: [], cloudConsent: () => null, models: null, realClaude: fakeClaude, freeBytes: () => 1e12 }, log: () => {},
    });
    expect(r!.verdict).toBe('pass');
    const receipt = validatePublicReceipt(JSON.parse(readFileSync(pub, 'utf-8')));
    expect(receipt.memoryHash).toBe(cand.memoryHash);
    expect(receipt.commit).toBe(cand.commit);
    expect(receipt.reference.version).toBe('0.41.23');
    expect(receipt.digest).toBe(sha256(readFileSync(r!.receipt)));
    expect(r!.receipt).toBe(join(store, 'receipts', `${cand.memoryHash}.json`));
    expect(receipt.kinds.all!.mustArrive).toBe(1);
    const priv = JSON.parse(readFileSync(r!.receipt, 'utf-8')) as { rows: Array<{ identity: string; run: number }> };
    expect(priv.rows).toHaveLength(8);
    expect((priv as unknown as { whenSha: string }).whenSha).toBe(whenLinesShaOf(frozenWhenLinesDir(store)));
    expect(readFileSync(pub, 'utf-8')).not.toMatch(/acme-case|knowledge\/|\/Users\//);
  });

  it('a second gate on the same frozen exam gives every judge input of a run index the answer it got the first time', async () => {
    const cand = fakeBuild('acme22', '0.41.24');
    const ref = fakeBuild('acme23', '0.41.23');
    writeCases(store, [mkCase()]);
    freezeGateSlice(store, ['acme-case-1'], { perCaseMs: 8000, parallel: 2 });
    writeBaseline(store, { version: 1, at: AT, setSha: sha256('set'), reference: { build: ref.id, identity: buildIdentity(ref), version: '0.41.23', entrySha: sha256('e') }, spread: {}, spreadRuns: 3, rows: [], notes: {} });
    freezeAcme(store);
    const gate = () => runGate({
      candidate: 'unused', confirm: true, store, publicPath: join(root, 'R.json'), runs: 2, parallel: 2, builds: { candidate: cand, reference: ref },
      cloneOf: async () => clone(), replayOptions: { live: [], cloudConsent: () => null, models: null, realClaude: fakeClaude, freeBytes: () => 1e12 }, log: () => {},
    });
    await gate();
    const first = JSON.parse(readFileSync(join(store, 'receipts', `${cand.memoryHash}.json`), 'utf-8')) as { rows: ReplayRow[] };
    const calls = first.rows.reduce((s, r) => s + r.shimCalls, 0);
    expect(calls).toBeGreaterThan(0);
    for (const r of first.rows) expect(r.judgeInputShas).toHaveLength(r.shimCalls);
    // Answers live in this run's real model: make any new call fail loudly.
    writeFileSync(fakeClaude, `#!${process.execPath}\nprocess.exit(7);\n`);
    const r2 = await gate();
    expect(r2!.verdict).toBe('pass');
    const second = JSON.parse(readFileSync(r2!.receipt, 'utf-8')) as { rows: ReplayRow[] };
    expect(second.rows.reduce((s, r) => s + (r.reusedCalls ?? 0), 0)).toBe(calls);
    // Same deliveries; only the spend differs (a pinned answer costs nothing).
    const del = (rows: ReplayRow[]) => rows.map((r) => { const { usd: _u, ...d } = stable(r.delivered) as Record<string, unknown>; return [r.build, r.run, JSON.stringify(d)]; }).sort();
    expect(del(second.rows)).toEqual(del(first.rows));
  });

  it('a cut-off gate resumes from its journal, and a written verdict leaves none behind', async () => {
    const cand = fakeBuild('acme24', '0.41.24');
    const ref = fakeBuild('acme25', '0.41.23');
    writeCases(store, [mkCase(), mkCase({ id: 'acme-case-2' })]);
    freezeGateSlice(store, ['acme-case-1', 'acme-case-2'], { perCaseMs: 8000, parallel: 1 });
    writeBaseline(store, { version: 1, at: AT, setSha: sha256('set'), reference: { build: ref.id, identity: buildIdentity(ref), version: '0.41.23', entrySha: sha256('e') }, spread: {}, spreadRuns: 3, rows: [], notes: {} });
    freezeAcme(store);
    let clones = 0;
    const lines: string[] = [];
    const gate = (cutAt: number) => runGate({
      candidate: 'unused', confirm: true, store, publicPath: join(root, 'R.json'), runs: 2, parallel: 1, builds: { candidate: cand, reference: ref },
      cloneOf: async () => { if (++clones === cutAt) throw new Error('cut off'); return clone(); },
      replayOptions: { live: [], cloudConsent: () => null, models: null, realClaude: fakeClaude, freeBytes: () => 1e12 }, log: (s) => lines.push(s),
    });
    await expect(gate(2)).rejects.toThrow('cut off');
    const dir = join(store, 'gate-journal');
    expect(readdirSync(dir)).toHaveLength(1);
    const kept = readJournal(join(dir, readdirSync(dir)[0]!));
    expect(kept).toHaveLength(4);
    const r = await gate(0);
    expect(r!.verdict).toBe('pass');
    expect(lines.join('\n')).toContain('resuming: 4 rows');
    // Only the unfinished case was replayed: 1 clone done, 1 cut, then 1 more.
    expect(clones).toBe(3);
    expect((JSON.parse(readFileSync(r!.receipt, 'utf-8')) as { rows: unknown[] }).rows).toHaveLength(8);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('refuses a frozen slice that names a case outside the train half', async () => {
    writeCases(store, [mkCase(), mkCase({ id: 'acme-held-1', half: 'held' })]);
    freezeGateSlice(store, ['acme-case-1', 'acme-held-1'], { perCaseMs: 8000, parallel: 2 });
    writeBaseline(store, { version: 1, at: AT, setSha: sha256('set'), reference: { build: 'b', identity: 'installed:' + sha256('e'), version: '0.41.23', entrySha: sha256('e') }, spread: {}, spreadRuns: 3, rows: [], notes: {} });
    await expect(runGate({ candidate: 'unused', confirm: true, store, publicPath: join(root, 'R.json'), log: () => {} })).rejects.toThrow(/train only/);
  });
});


describe('rulesStoreAsOf', () => {
  const store = {
    version: 1, view_hash: 'abc',
    rules: [
      { id: 'old', events: [{ at: '2026-01-01T00:00:00Z', op: 'create', status: 'active' }, { at: '2026-01-09T00:00:00Z', op: 'undo' }] },
      { id: 'later', events: [{ at: '2026-01-07T00:00:00Z', op: 'create', status: 'active' }] },
    ],
  };
  it('keeps the store as it stood at the turn: later events and later rules gone, the view hash dropped', () => {
    const r = rulesStoreAsOf(store, '2026-01-05T00:00:00Z') as { rules: Array<{ id: string; events: unknown[] }>; view_hash?: string };
    expect(r.rules.map((x) => x.id)).toEqual(['old']);
    expect(r.rules[0]!.events).toHaveLength(1);
    expect(r.view_hash).toBeUndefined();
  });
  it('is null for a store it does not know or a bad time', () => {
    expect(rulesStoreAsOf({ nope: 1 }, '2026-01-05T00:00:00Z')).toBeNull();
    expect(rulesStoreAsOf(store, 'not a time')).toBeNull();
  });
});

describe('carryWhenLines', () => {
  it("copies the live vault's needed-when store into the scratch home under the clone's vault id", () => {
    const home = join(root, 'livehome');
    const live = join(root, 'projects', 'acme-shop');
    mkdirSync(join(live, '_dream_context'), { recursive: true });
    mkdirSync(join(home, '.dreamcontext', 'when-lines'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme-shop', path: live }] }));
    const line = `${JSON.stringify({ docKey: 'knowledge/cart', hash: 'abc', lines: ['How does the cart total work?'], at: AT })}\n`;
    writeFileSync(join(home, '.dreamcontext', 'when-lines', `${vaultIdOf(join(live, '_dream_context'))}.jsonl`), line);
    const brain = join(root, 'copy', '_dream_context');
    mkdirSync(brain, { recursive: true });
    const scratch = join(root, 'scratch-home');
    expect(carryWhenLines('acme-shop', brain, scratch, { home })).toBe(true);
    const dst = join(scratch, '.dreamcontext', 'when-lines', `${vaultIdOf(brain)}.jsonl`);
    expect(readFileSync(dst, 'utf-8')).toBe(line);
    expect(statSync(dst).mode & 0o777).toBe(0o600);
    expect(carryWhenLines('not-registered', brain, join(root, 'scratch-2'), { home })).toBe(false);
  });

  it('the gate reads the frozen copy, never the live store sleep rewrites, and the freeze sha follows its content', () => {
    const home = join(root, 'livehome');
    const live = join(root, 'projects', 'acme-shop');
    mkdirSync(join(live, '_dream_context'), { recursive: true });
    mkdirSync(join(home, '.dreamcontext', 'when-lines'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme-shop', path: live }] }));
    const liveFile = join(home, '.dreamcontext', 'when-lines', `${vaultIdOf(join(live, '_dream_context'))}.jsonl`);
    const v1 = `${JSON.stringify({ docKey: 'knowledge/cart', hash: 'abc', lines: ['How does the cart total work?'], at: AT })}\n`;
    writeFileSync(liveFile, v1);
    const frozen = join(root, 'store-x', 'when-lines');
    expect(whenLinesShaOf(frozen)).toBeNull();
    // A vault missing from the live registry refuses the whole freeze, before anything is written.
    expect(() => freezeWhenLines(frozen, ['acme-shop', 'not-registered'], { home })).toThrow(WhenLinesUnregistered);
    expect(whenLinesShaOf(frozen)).toBeNull();
    // A registered vault with no store is recorded as such, told apart from one never frozen.
    const bare = join(root, 'projects', 'acme-bare');
    mkdirSync(join(bare, '_dream_context'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme-shop', path: live }, { name: 'acme-bare', path: bare }] }));
    const f1 = freezeWhenLines(frozen, ['acme-shop', 'acme-shop', 'acme-bare'], { home });
    const sha1 = f1.sha;
    expect(f1.vaults).toEqual({ 'acme-bare': 'no-store', 'acme-shop': 'frozen' });
    expect(frozenWhenVaults(frozen)).toEqual(f1.vaults);
    expect(readdirSync(frozen).sort()).toEqual(['acme-shop.jsonl', 'manifest.json']);
    // A stray file the judge never reads does not move the sha.
    writeFileSync(join(frozen, 'stale-vault.jsonl'), 'x\n');
    expect(whenLinesShaOf(frozen)).toBe(sha1);
    // Sleep rewrites the live store: the frozen copy and its sha do not move.
    writeFileSync(liveFile, v1 + `${JSON.stringify({ docKey: 'knowledge/cart', hash: 'def', lines: ['Cart totals with coupons'], at: AT })}\n`);
    expect(whenLinesShaOf(frozen)).toBe(sha1);
    const brain = join(root, 'copy', '_dream_context');
    mkdirSync(brain, { recursive: true });
    const scratch = join(root, 'scratch-home');
    expect(carryWhenLines('acme-shop', brain, scratch, { home, frozen })).toBe(true);
    expect(readFileSync(join(scratch, '.dreamcontext', 'when-lines', `${vaultIdOf(brain)}.jsonl`), 'utf-8')).toBe(v1);
    expect(carryWhenLines('not-registered', brain, join(root, 'scratch-2'), { home, frozen })).toBe(false);
    // A re-freeze takes the new content and changes the sha.
    const f2 = freezeWhenLines(frozen, ['acme-shop'], { home });
    expect(f2.sha).not.toBe(sha1);
    // The new freeze replaces the old one whole: the stray and the dropped vault's state are gone.
    expect(readdirSync(frozen).sort()).toEqual(['acme-shop.jsonl', 'manifest.json']);
    expect(frozenWhenVaults(frozen)).toEqual({ 'acme-shop': 'frozen' });
  });
});
