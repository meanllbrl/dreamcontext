// Delivery replay: one build's real hooks over the fixed set, on each case's turn-time brain.
//
//   npx tsx scripts/memory-eval/delivery.ts --build <checkout with dist/> --name <row> [--half train] [--cases id,id] [--parallel 4]
//          [--shape claude|codex] [--prior-recall] [--confirm]
//
// Per case: a fresh CoW copy of its turn-time clone, a fresh fake HOME (cloud consent granted by the
// measured build's own function, the recall key, an APFS clone of the nano model, nothing else),
// the build's `hook session-start` (again at each SessionStart boundary of the session), every prior
// prompt of the session through its `hook user-prompt-submit` under the case's session id (output
// dropped), then the case turn, each at its own time (clock preload). Stored: the SessionStart text,
// the prompt block, the served tier, the delivered files. A case served by another mode or tier than
// declared refuses the run (`bm25_confident` is a normal cloud-index outcome).
//
// Paid: only the per-case index top-up (chunks the turn-time rollback changed; cents, booked first).

import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import {
  Args, REPO, SpendGuard, cloneRootDir, legacyVaults, epochDir, isMain, mkdir0700, pool, readJsonl, realHome, resultsDir,
  rmrf, setJsonPath, sha256, write0600, writeJsonl,
} from './lib.js';
import { readSet, verifySet, type CaseExtract, type FixedSet } from './fixed-set.js';
import { cowCopy, turnClone } from './turn-clone.js';
import { hookEnv as benchHookEnv, installBin } from './bench/hook-env.js';

export { CLOCK } from './bench/hook-env.js';
export const DECLARED_TIER = 'cloud-index';
export const NANO_REL = join('.dreamcontext', 'models', 'onnx-community', 'voyage-4-nano-ONNX');

export interface BuildInfo { root: string; dist: string; commit: string; dirty: boolean; distSha: string }

export function buildInfo(root: string): BuildInfo {
  const abs = resolve(root);
  const dist = join(abs, 'dist', 'index.js');
  if (!existsSync(dist)) throw new Error(`${abs} has no dist/index.js: build it first (npm run build:cli).`);
  const commit = spawnSync('git', ['-C', abs, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).stdout.trim();
  const dirty = spawnSync('git', ['-C', abs, 'status', '--porcelain', '--', 'src'], { encoding: 'utf-8' }).stdout.trim() !== '';
  const cli = join(abs, 'dist', 'cli.js');
  return { root: abs, dist, commit, dirty, distSha: sha256(readFileSync(existsSync(cli) ? cli : dist)).slice(0, 16) };
}

// ─── the recall block ───────────────────────────────────────────────────────

export interface DeliveredFile { type: string; rel: string; title: string | null; full: boolean; key: string }
export interface ParsedBlock { header: string | null; label: string | null; files: DeliveredFile[]; chars: number; whyLines: string[]; excerptLines: number }

const HEADER = /^— Memory recall \((.+?)\) —$/;
const ENTRY = /^ {2}\[([\w-]+)\] (\S+)(?: — (.*?))?(?: {2}\(.*\))?$/;

/** A delivered path -> its gold doc key (docKey: `type/basename`, task side files keep their path). */
export function keyOfDelivered(type: string, rel: string): string {
  const side = /^state\/((?:assets|archive)\/.+?)(?:\.md)?$/.exec(rel);
  if (type === 'task' && side) return `task/${side[1]}`;
  const base = rel.split('/').pop()!.replace(/\.md$/, '');
  return `${type}/${base}`;
}

export function parseRecallBlock(text: string): ParsedBlock {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => HEADER.test(l.trim()));
  if (at < 0) return { header: null, label: null, files: [], chars: 0, whyLines: [], excerptLines: 0 };
  const header = lines[at]!.trim();
  const label = HEADER.exec(header)![1]!;
  const files: DeliveredFile[] = [];
  const whyLines: string[] = [];
  let excerptLines = 0;
  let end = at + 1;
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.trim() === '' || /^— /.test(l.trim()) || /^\S/.test(l)) break;
    end = i + 1;
    const m = ENTRY.exec(l);
    if (m) {
      const full = m[3] === undefined;
      files.push({ type: m[1]!, rel: m[2]!, title: m[3] ?? null, full, key: keyOfDelivered(m[1]!, m[2]!) });
      continue;
    }
    if (/^ {4}Why: /.test(l)) whyLines.push(l.replace(/^ {4}Why: /, ''));
    if (/^ {4}> /.test(l)) excerptLines++;
  }
  return { header, label, files, chars: lines.slice(at, end).join('\n').length, whyLines, excerptLines };
}

/** A changelog hit names `core/CHANGELOG.json`; its entry is found by the text the line shows. */
export function resolveChangelogKeys(files: DeliveredFile[], block: string, changelogJson: string | null): void {
  if (!changelogJson) return;
  let entries: Array<{ date?: string; scope?: string; type?: string; summary?: string; description?: string }> = [];
  try { const v = JSON.parse(changelogJson); entries = Array.isArray(v) ? v : (v.entries ?? []); } catch { return; }
  const lines = block.split('\n');
  for (const f of files) {
    if (f.type !== 'changelog') continue;
    const i = lines.findIndex((l) => l.includes(`[changelog] ${f.rel}`) && (f.title === null || l.includes(f.title)));
    const shown = (f.title ?? lines[i + 1]?.replace(/^\s*Why:\s*/, '') ?? '').replace(/…$/, '').trim().slice(0, 60);
    const idx = entries.findIndex((e) => shown && `${e.summary ?? ''} ${e.description ?? ''}`.includes(shown));
    if (idx >= 0) { const e = entries[idx]!; f.key = `changelog/changelog#${e.date}-${e.scope || e.type}-${idx}`; }
  }
}

/** The texts that ask the agent to sleep or remind it of sleep (criterion 6): none may appear in a replayed block. */
export const SLEEP_LINE_PATTERNS: readonly RegExp[] = [
  /consolidat(e|ion) before starting new work/i,
  /Sleep debt/i,
  /\bsleep debt\b/i,
  /run (a )?sleep/i,
  /\/sleep\b/,
  /pending (sleep|session)/i,
  /Auto sleep is (ON|PAUSED)/i,
  /consolidation (is )?(in progress|running)/i,
  /sleep (is )?due/i,
  /rhythm/i,
];
/**
 * Hook lines that match a sleep text. The recall block's own entries (from its `— Memory recall` header
 * to the next blank line: file paths, titles, Why and excerpt lines) are file content, not a hook
 * directive, so a recalled `sleep-consolidation.md` is never counted as a sleep line.
 */
export function sleepLinesIn(text: string): string[] {
  const out: string[] = [];
  let inRecall = false;
  for (const l of text.split('\n')) {
    if (/^— Memory recall\b/.test(l)) { inRecall = true; continue; }
    // The block ends where parseRecallBlock ends it: a blank line or a line that is not indented.
    if (inRecall) { if (l.trim() !== '' && /^\s/.test(l)) continue; inRecall = false; }
    if (SLEEP_LINE_PATTERNS.some((re) => re.test(l))) out.push(l);
  }
  return out;
}

// ─── fake HOME and copies ───────────────────────────────────────────────────

/** The env variable the product reads the recall key from when its file holds none (recall-cloud-config.ts). */
export const RECALL_KEY_ENV = 'DREAMCONTEXT_RECALL_OPENROUTER_KEY';

/** The recall key for a hook's environment, read from the real config at call time; never written to disk (SG4). */
export function recallKeyEnv(): Record<string, string> {
  try {
    const real = JSON.parse(readFileSync(join(realHome(), '.dreamcontext', 'recall-cloud.json'), 'utf-8')) as { openRouterKey?: unknown };
    if (typeof real.openRouterKey === 'string' && real.openRouterKey) return { [RECALL_KEY_ENV]: real.openRouterKey };
  } catch { /* no config */ }
  const env = process.env[RECALL_KEY_ENV];
  return env ? { [RECALL_KEY_ENV]: env } : {};
}

export function makeFakeHome(dir: string): string {
  rmrf(dir);
  mkdir0700(join(dir, '.dreamcontext'));
  const real = JSON.parse(readFileSync(join(realHome(), '.dreamcontext', 'recall-cloud.json'), 'utf-8')) as Record<string, unknown>;
  // Spend settings only: no other vault's consent travels, and the key is never written (SG4): it
  // travels in the environment only (recallKeyEnv).
  const cfg = { spend: real.spend, vaults: {} };
  write0600(join(dir, '.dreamcontext', 'recall-cloud.json'), JSON.stringify(cfg, null, 2));
  const nano = join(realHome(), NANO_REL);
  mkdir0700(join(dir, '.dreamcontext', 'models', 'onnx-community'));
  // `-c` (an APFS clone) is macOS's own flag: GNU cp, on Linux and in Git Bash, refuses it.
  const flags = process.platform === 'darwin' ? ['-c', '-R'] : ['-R'];
  const r = spawnSync('cp', [...flags, nano, join(dir, NANO_REL)], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`nano model clone failed: ${r.stderr}`);
  return dir;
}

type BuildModule = Record<string, (...a: unknown[]) => unknown>;
const modCache = new Map<string, Promise<BuildModule>>();
export function buildModule(build: BuildInfo, rel: string): Promise<BuildModule> {
  const p = join(build.root, rel);
  if (!modCache.has(p)) modCache.set(p, import(pathToFileURL(p).href) as Promise<BuildModule>);
  return modCache.get(p)!;
}

/** The measured build's own consent grant, for this copy's real path, into the fake HOME. */
export async function grantConsent(build: BuildInfo, root: string, home: string): Promise<void> {
  const m = await buildModule(build, 'src/lib/recall-cloud-config.ts');
  m.grantVaultConsent!(root, { tier: DECLARED_TIER, rerankModel: null, surface: 'cli' }, home);
}

/**
 * Top up a case clone's voyage index: rows the snapshot already holds are reused, only chunks the
 * rollback changed are embedded. Runs under eval consent with a builder HOME whose eval-frozen
 * resolves to the real one (so the owner's usage ledger is not touched).
 */
export async function topUpIndex(build: BuildInfo, root: string, guard: SpendGuard, id: string): Promise<{ embedded: number; usd: number; aborted: string | null }> {
  const home = join(cloneRootDir(), '_builder-home');
  if (!existsSync(join(home, '.dreamcontext', 'recall-cloud.json'))) {
    makeFakeHome(home);
    spawnSync('ln', ['-s', join(realHome(), '.dreamcontext', 'eval-frozen'), join(home, '.dreamcontext', 'eval-frozen')]);
  }
  // The builder process reads the key from its own env (the fake HOME's file holds none, SG4).
  Object.assign(process.env, recallKeyEnv());
  const rec = await buildModule(build, 'src/lib/recall.ts');
  const vs = await buildModule(build, 'src/lib/embeddings/vector-store.ts');
  const corpus = rec.buildCorpus!(root);
  const plan = vs.planCloudIndex!(root, 'voyage-4', corpus) as { toEmbed: number; estUsd: number };
  const est = Number(plan.estUsd ?? 0);
  const max = Math.max(0.05, est * 3 + 0.02);
  guard.book(`index-${id}`, max);
  const seedVectors = seedPool();
  const res = await vs.buildCloudIndex!(root, 'voyage-4', corpus, { trigger: 'eval', evalConsent: true, home, maxUsd: max, seedVectors }) as { embedded: number; spentUsd: number; aborted: string | null };
  guard.settle(`index-${id}`, res.spentUsd);
  addRows(seedVectors, root);
  return { embedded: res.embedded, usd: res.spentUsd, aborted: res.aborted };
}

/** hash -> vector rows of one vault's voyage-4 index. */
export function readRows(root: string): Map<string, Float32Array> {
  const out = new Map<string, Float32Array>();
  try {
    const m = JSON.parse(readFileSync(join(root, '.embeddings', 'voyage-4.json'), 'utf-8')) as { dims: number; rows: string[] };
    const buf = readFileSync(join(root, '.embeddings', 'voyage-4.f32'));
    const all = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
    m.rows.forEach((h, i) => { if ((i + 1) * m.dims <= all.length) out.set(h, all.slice(i * m.dims, (i + 1) * m.dims)); });
  } catch { /* no index */ }
  return out;
}

function addRows(pool: Map<string, Float32Array>, root: string): void {
  for (const [h, v] of readRows(root)) if (!pool.has(h)) pool.set(h, v);
}

let seeds: Map<string, Float32Array> | null = null;
/** Every row embedded so far: both snapshots and every case base, so a file version is embedded once. */
export function seedPool(): Map<string, Float32Array> {
  if (seeds) return seeds;
  seeds = new Map();
  for (const v of legacyVaults()) { addRows(seeds, join(epochDir(), 'vaults', v, '_dream_context')); addRows(seeds, join(epochDir(), 'fixed', 'S1', v, '_dream_context')); }
  if (existsSync(cloneRootDir())) for (const n of readdirSync(cloneRootDir())) if (existsSync(join(cloneRootDir(), n, '.ready'))) addRows(seeds, join(cloneRootDir(), n, '_dream_context'));
  return seeds;
}

// ─── running a hook ─────────────────────────────────────────────────────────

export interface HookRun { stdout: string; stderr: string; code: number | null; ms: number }

/** Variables a run sets on every hook it replays (`--env K=V,K=V`: a measured arm, e.g. DREAMCONTEXT_TURN_CTX). */
export const RUN_ENV: Record<string, string> = {};

/**
 * The landed replay's hook env, now from bench/hook-env.ts (the one place it is defined, plan
 * hafiza-en-iyi C5): the bin folder `<home>/.bin` holds the `claude` shim (MEMORY_EVAL_CLAUDE_SHIM, a
 * node script; without one a refusing `claude`) and the recording `npm`. RUN_ENV and `extra` may not
 * name HOME, PATH or an isolation switch (hookEnv throws).
 */
export function hookEnv(home: string, at: string, extra: Record<string, string> = {}): Record<string, string> {
  const binDir = join(home, '.bin');
  if (!existsSync(join(binDir, 'claude')) || !existsSync(join(binDir, 'npm'))) {
    installBin(binDir, { claude: process.env.MEMORY_EVAL_CLAUDE_SHIM || undefined, npmRecorder: true });
  }
  return benchHookEnv({ scratchHome: home, binDir, at, extra: { ...recallKeyEnv(), ...RUN_ENV, ...extra } });
}

export function runHook(build: BuildInfo, event: string, input: Record<string, unknown>, o: { cwd: string; env: Record<string, string>; shape: 'claude' | 'codex'; timeoutMs?: number }): Promise<HookRun> {
  const args = [build.dist, 'hook', event, ...(o.shape === 'codex' ? ['--format', 'codex'] : [])];
  const t0 = performance.now();
  return new Promise((res) => {
    const child = spawn(process.execPath, args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf-8'); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString('utf-8'); });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, o.timeoutMs ?? 60_000);
    child.on('close', (code) => { clearTimeout(timer); res({ stdout: out, stderr: err, code, ms: performance.now() - t0 }); });
    child.stdin.on('error', () => { /* a hook that exits before reading its input */ });
    child.stdin.end(JSON.stringify(input));
  });
}

/** The hybrid path's timing line (`DREAMCONTEXT_RECALL_TIMING=1`), or null when recall did not take it. */
export function timingOf(stderr: string): { tier: string; querySource: string; fallback: string } | null {
  for (const l of stderr.split('\n').reverse()) {
    const t = l.trim();
    if (!t.startsWith('{')) continue;
    try { const v = JSON.parse(t); if (v && typeof v.tier === 'string' && 'querySource' in v) return v; } catch { /* not ours */ }
  }
  return null;
}

/** A served tier other than the declared one refuses the run; a dense gate skip is normal. */
export function servedProblem(t: ReturnType<typeof timingOf>, label: string | null): string | null {
  if (label && /^BM25/.test(label)) return `served ${label}`;
  if (t === null) return null; // no recall ran (a filler or a machine turn): nothing was served
  if (t.tier !== DECLARED_TIER) return `served tier ${t.tier}`;
  if (t.querySource === 'none' && t.fallback !== 'none' && t.fallback !== 'bm25_confident') return `fell back: ${t.fallback}`;
  return null;
}

// ─── one case ───────────────────────────────────────────────────────────────

export interface DeliveryRow {
  id: string; build: string; commit: string; distSha: string; shape: string;
  label: string | null; tierLabel: string | null; timing: ReturnType<typeof timingOf>;
  delivered: DeliveredFile[]; blockChars: number; promptChars: number; whyLines: string[]; excerptLines: number;
  sleepLines: string[]; sessionStartSleepLines: string[]; hookMs: number; priorRuns: number; retries: number;
  problem: string | null; turnSha: string; startSha: string;
}

export interface CaseOptions { build: BuildInfo; name: string; shape: 'claude' | 'codex'; priorRecall: boolean; guard: SpendGuard; store: string; keepCopy?: boolean }

export function caseDirOf(id: string): string { return join(cloneRootDir(), id); }

/** The case's base clone (turn-time brain + topped-up index), made once and reused by every replay. */
export async function ensureCaseBase(e: CaseExtract, o: CaseOptions): Promise<string> {
  const dir = caseDirOf(e.id);
  if (existsSync(join(dir, '.ready'))) return dir;
  const mustKeys = Object.keys(e.must).filter((k) => !k.includes('::'));
  const r = turnClone({ id: e.id, vault: e.vault, at: e.at, mustKeys });
  const up = await topUpIndex(o.build, r.root, o.guard, e.id);
  if (up.aborted) throw new Error(`${e.id}: index top-up aborted (${up.aborted})`);
  write0600(join(dir, '.ready'), JSON.stringify({ at: new Date().toISOString(), embedded: up.embedded, usd: up.usd, label: r.label, counts: r.counts, gapHours: r.gapHours }));
  return dir;
}

export async function replayCase(e: CaseExtract, o: CaseOptions): Promise<DeliveryRow> {
  const base = await ensureCaseBase(e, o);
  const tag = `${o.name}-${o.shape}`;
  const copy = cowCopy(base, tag);
  const home = makeFakeHome(`${copy}.home`);
  const root = join(copy, '_dream_context');
  try {
    await grantConsent(o.build, root, home);
    const sid = e.session;
    const prior = e.prior;
    let startText = '';
    const start = async (at: string, source: string): Promise<void> => {
      const r = await runHook(o.build, 'session-start', { session_id: sid, source, cwd: copy, hook_event_name: 'SessionStart' }, { cwd: copy, env: hookEnv(home, at), shape: o.shape });
      startText = r.stdout;
    };
    let priorRuns = 0;
    for (let i = 0; i < prior.length; i++) {
      const p = prior[i]!;
      if (p.start) await start(p.at || e.at, i === 0 ? 'startup' : 'compact');
      const extra: Record<string, string> = o.priorRecall ? {} : { DREAMCONTEXT_MEMORY_HOOK: '0' };
      await runHook(o.build, 'user-prompt-submit', { session_id: sid, prompt: p.text, cwd: copy, hook_event_name: 'UserPromptSubmit' }, { cwd: copy, env: hookEnv(home, p.at || e.at, extra), shape: o.shape });
      priorRuns++;
    }
    if (prior.length === 0 || e.startBeforeTurn) await start(e.at, prior.length === 0 ? 'startup' : 'compact');
    let retries = 0;
    let turn: HookRun | null = null;
    for (let attempt = 0; attempt <= 3; attempt++) {
      turn = await runHook(o.build, 'user-prompt-submit', { session_id: sid, prompt: e.raw, cwd: copy, hook_event_name: 'UserPromptSubmit' }, { cwd: copy, env: hookEnv(home, e.at), shape: o.shape });
      if (turn.code === 0) break;
      retries++;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt * (1 + Math.random() * 0.5)));
    }
    const out = o.shape === 'codex' ? codexText(turn!.stdout) : turn!.stdout;
    const parsed = parseRecallBlock(out);
    let changelog: string | null = null;
    try { changelog = readFileSync(join(root, 'core', 'CHANGELOG.json'), 'utf-8'); } catch { /* none */ }
    resolveChangelogKeys(parsed.files, out, changelog);
    const timing = timingOf(turn!.stderr);
    const startOut = o.shape === 'codex' ? codexText(startText) : startText;
    const row: DeliveryRow = {
      id: e.id, build: o.name, commit: o.build.commit, distSha: o.build.distSha, shape: o.shape,
      label: e.label, tierLabel: parsed.label, timing,
      delivered: parsed.files, blockChars: parsed.chars, promptChars: out.length, whyLines: parsed.whyLines, excerptLines: parsed.excerptLines,
      sleepLines: sleepLinesIn(out), sessionStartSleepLines: sleepLinesIn(startOut), hookMs: Math.round(turn!.ms), priorRuns, retries,
      problem: turn!.code !== 0 ? `hook exit ${turn!.code}: ${turn!.stderr.slice(0, 200)}` : servedProblem(timing, parsed.label),
      turnSha: sha256(out.replace(/^\{.*"corpusMs".*\}$/gm, '')), startSha: sha256(startOut),
    };
    write0600(join(o.store, 'blocks', `${e.id}.prompt.txt`), out);
    write0600(join(o.store, 'blocks', `${e.id}.start.txt`), startOut);
    // DREAMCONTEXT_RECALL_POOL=1 (--env): the turn's whole candidate pool, for fitting the relevance rule (fit-band.ts).
    const pool = turn!.stderr.split('\n').find((l) => l.startsWith('{"recallPool"'));
    if (pool) write0600(join(o.store, 'blocks', `${e.id}.pool.json`), pool);
    return row;
  } finally {
    if (!o.keepCopy) { rmrf(copy); rmrf(home); }
  }
}

/** Codex hook output is JSON (`additionalContext`); the text inside is what the model reads. */
export function codexText(stdout: string): string {
  const t = stdout.trim();
  if (!t.startsWith('{')) return stdout;
  try {
    const v = JSON.parse(t) as { hookSpecificOutput?: { additionalContext?: string }; additionalContext?: string; systemMessage?: string };
    return v.hookSpecificOutput?.additionalContext ?? v.additionalContext ?? v.systemMessage ?? stdout;
  } catch { return stdout; }
}

// ─── a whole run ────────────────────────────────────────────────────────────

/** Cases the prompt hook serves (owner and child turns). Dispatch turns reach the agent through the Agent tool's prompt, which no step changes. */
export function replayable(set: FixedSet, half: string): CaseExtract[] {
  return Object.values(set.cases).map((c) => c.extract).filter((e) => e.half === half && e.surface !== 'dispatch');
}

async function main(): Promise<void> {
  const a = new Args();
  const set = readSet();
  verifySet(set);
  const build = buildInfo(a.str('build', REPO));
  const name = a.str('name', build.commit.slice(0, 9));
  const half = a.str('half', 'train');
  const shape = (a.str('shape', 'claude') === 'codex' ? 'codex' : 'claude') as 'claude' | 'codex';
  for (const kv of a.str('env', '').split(',').filter(Boolean)) { const i = kv.indexOf('='); if (i > 0) RUN_ENV[kv.slice(0, i)] = kv.slice(i + 1); }
  let cases = replayable(set, half);
  if (a.has('cases')) { const want = new Set(a.str('cases').split(',')); cases = cases.filter((c) => want.has(c.id)); }
  const fresh = cases.filter((c) => !existsSync(join(caseDirOf(c.id), '.ready'))).length;
  const guard = new SpendGuard({ script: 'delivery', capUsd: a.num('cap', 1), confirm: a.has('confirm') });
  guard.announce(fresh, 0.002, 0.05, `index top-up for ${fresh} new case clones (only chunks the turn-time rollback changed)`);
  if (fresh > 0 && !a.has('confirm')) return;
  const store = join(resultsDir(), `delivery-${half}-${name}-${shape}`);
  mkdir0700(store);
  const t0 = Date.now();
  let done = 0;
  const rows = await pool(cases, a.num('parallel', 4), async (e) => {
    const r = await replayCase(e, { build, name, shape, priorRecall: a.has('prior-recall'), guard, store });
    done++;
    if (done % 10 === 0 || done === cases.length) console.log(`  ${done}/${cases.length} (${Math.round((Date.now() - t0) / 1000)} s)`);
    return r;
  });
  writeJsonl(join(store, 'rows.jsonl'), rows);
  write0600(join(store, 'meta.json'), JSON.stringify({ build, name, half, shape, env: RUN_ENV, set: set.sha, at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), priorRecall: a.has('prior-recall') }, null, 2));
  const problems = rows.filter((r) => r.problem);
  console.log(`delivery ${name} ${half} ${shape}: ${rows.length} cases, ${problems.length} problems, ${rows.filter((r) => r.sleepLines.length).length} blocks with a sleep line -> ${store}`);
  for (const p of problems.slice(0, 10)) console.log(`  ${p.id}: ${p.problem}`);
  if (problems.some((p) => /served|fell back/.test(p.problem!))) { console.error('A case was served by another mode or tier than declared: this run does not count.'); process.exitCode = 3; }
}


if (isMain(import.meta.url)) main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
