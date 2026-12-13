// The private gate (plan hafiza-en-iyi C8, D9, D10): the candidate tree against the build the owner
// runs, on the train-only gate slice, twice each, interleaved; writes the private receipt (per-case
// rows, under the store) and the public one (aggregate numbers only, eval/memory-gate/RECEIPT.json).
//
// A paid run is about an hour: 52 cases x 2 runs took 3829 s (13 Dec 2026). Its ceiling under
// `builder heavy` is declared here, with room for a grown slice or a slowed machine; re-measure after
// a re-freeze. A run cut off anyway resumes from its journal when the same command is run again.
// builder-heavy-max-run: 150
//
//   dreamcontext builder heavy --detach -- npx vite-node --script scripts/memory-eval/bench/gate.ts --candidate . --confirm
//
//   vite-node --script scripts/memory-eval/bench/gate.ts --candidate <tree> [--reference <tree>] [--runs 2]
//       [--parallel 4] [--cap 6] [--confirm] [--public <path>]
//   vite-node --script scripts/memory-eval/bench/gate.ts --freeze-slice [--per-case-ms 8000] [--parallel 4] [--budget-min 15]
//   vite-node --script scripts/memory-eval/bench/gate.ts --freeze-when-lines
//
// Exports (stable):
//   buildGateSlice(cases, o)     the slice's case ids: every train incident case, then the train cases of every
//                                gated kind round-robin, until one interleaved pair of runs fits in 15 minutes;
//                                refuses a held case (HeldCaseRefused)
//   freezeGateSlice(store, ids)  <store>/gate-slice.json
//   readGateSlice(store, train)  the frozen slice as train cases; an id that is not a train case is refused
//   setShaOf(store)              sha256 of the frozen set file (cases.jsonl)
//   receiptKinds(rows)           the public receipt's `kinds` (candidate means over its runs, 4 decimals)
//   runGate(o)                   the whole gate; returns the verdict and both receipt paths
//
// The candidate is built by buildOf (so the receipt's hash is the hash of the code that ran, and a dirty
// matched file refuses). The reference is the exam's pinned B (pinnedBuild) unless --reference names a tree. The allowed
// difference per metric is the spread in <store>/baseline.json (W3). Held cases never enter (D8).
// The judge's "needed when" lines come from the exam's frozen copy (--freeze-when-lines; the gate refuses
// without one), and its answers are pinned per input and run index (shim step 7), so a verdict moves only
// when the code changes what memory delivers (eval/memory-gate/README.md, "What the gate holds still").

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Args, REPO, SpendGuard, isMain, sha256, sha256File, write0600 } from '../lib.js';
import { compareRuns, meanRows, readBaseline, type Comparison, type Spread } from './compare.js';
import { storeRoot } from './paths.js';
import {
  KIND_NAMES, buildIdentity, casesPath, isTreeBuild, readCases, validatePublicReceipt,
  type Build, type Case, type KindName, type PublicReceipt, type ReceiptKind, type ScoreRow, type TurnClone,
} from './schema.js';
import {
  TURN_MAX_USD, buildOf, entryShaOf, freezeWhenLines, frozenWhenLinesDir, frozenWhenVaults, packageVersion, pinnedBuild, replayRuns, rootOfBuild, whenLinesShaOf,
  type ReplayOptions, type ReplayRow,
} from './replay.js';
import { kindsOf, scoreBuild, unpaired } from './score.js';

export const GATE_BUDGET_MS = 15 * 60_000;
export const DEFAULT_PER_CASE_MS = 8_000;
export const PUBLIC_RECEIPT = join(REPO, 'eval', 'memory-gate', 'RECEIPT.json');
export const slicePath = (store: string): string => join(store, 'gate-slice.json');
/** The rows of an unfinished gate, keyed by all that decides them: another build, set or slice starts afresh. */
export const journalPath = (store: string, key: readonly unknown[]): string => join(store, 'gate-journal', `${sha256(JSON.stringify(key)).slice(0, 32)}.jsonl`);
export const receiptPath = (store: string, memoryHash: string): string => join(store, 'receipts', `${memoryHash}.json`);

export class HeldCaseRefused extends Error {}
export class WhenLinesNotFrozen extends Error {}

/** An owner correction (a file or rule he had to supply): always in the slice. */
const isCorrection = (c: Case): boolean =>
  c.evidence.some((e) => e.source === 'incident' && e.kind !== 'skill-named-next')
  || c.expect.files.some((f) => f.source === 'incident') || c.expect.rules.some((r) => r.source === 'incident');

const isIncident = (c: Case): boolean =>
  c.evidence.some((e) => e.source === 'incident') || c.expect.files.some((f) => f.source === 'incident')
  || c.expect.skills.some((s) => s.source === 'incident') || c.expect.rules.some((r) => r.source === 'incident');

export interface SliceOptions {
  /** One replay's wall time (from the baseline's latency sample). */
  perCaseMs?: number;
  parallel?: number;
  budgetMs?: number;
  /** The gated kinds (default: every kind with cases, but `all`). */
  kinds?: readonly KindName[];
}

/**
 * The gate slice (C8): train owner corrections first (all of them), then each gated kind round-robin in
 * a seeded order (case sha), its incident cases before its headline cases, until one interleaved pair of
 * runs (each case on both builds once) fits the budget at `parallel` cases at once. A held case anywhere
 * is refused.
 */
export function buildGateSlice(cases: readonly Case[], o: SliceOptions = {}): string[] {
  const held = cases.filter((c) => c.half !== 'train');
  if (held.length) throw new HeldCaseRefused(`the gate slice is train only (D8): ${held.length} held case(s) were handed to it`);
  const per = o.perCaseMs ?? DEFAULT_PER_CASE_MS;
  const capacity = Math.max(1, Math.floor(((o.budgetMs ?? GATE_BUDGET_MS) * (o.parallel ?? 4)) / (2 * per)));
  const order = [...cases].sort((a, b) => a.sha.localeCompare(b.sha));
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const c of order) if (isCorrection(c)) { ids.push(c.id); seen.add(c.id); }
  // Per gated kind: its incident cases first (a skill the owner typed after the agent missed it), then
  // its headline cases. Skill incidents were 264 of 468 train cases on bench-202611: taken all first
  // they alone overran the budget fourfold and left agenda and quote out of the slice.
  const eligible = (c: Case, k: KindName): boolean => (c.headline || isIncident(c)) && kindsOf(c).includes(k);
  const kinds = (o.kinds ?? KIND_NAMES.filter((k) => k !== 'all')).filter((k) => order.some((c) => eligible(c, k)));
  const queues = kinds.map((k) => [...order.filter((c) => eligible(c, k) && isIncident(c)), ...order.filter((c) => eligible(c, k) && !isIncident(c))]);
  let progressed = true;
  while (ids.length < capacity && progressed) {
    progressed = false;
    for (const q of queues) {
      if (ids.length >= capacity) break;
      while (q.length && seen.has(q[0]!.id)) q.shift();
      const c = q.shift();
      if (!c) continue;
      ids.push(c.id); seen.add(c.id); progressed = true;
    }
  }
  return ids;
}

export interface GateSliceFile {
  version: 1; at: string; setSha: string; ids: string[]; perCaseMs: number; parallel: number;
  /** B's run-to-run spread on exactly these cases (baseline.ts --slice-spread); the full-train spread understates a slice's noise. */
  spread?: Spread; spreadFrom?: string;
}

export function readGateSliceFile(store: string): GateSliceFile | null {
  const p = slicePath(store);
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf-8')) as GateSliceFile) : null;
}

export function setShaOf(store: string): string {
  return sha256File(casesPath(store));
}

export function freezeGateSlice(store: string, ids: readonly string[], o: { perCaseMs: number; parallel: number }): GateSliceFile {
  const f: GateSliceFile = { version: 1, at: new Date().toISOString(), setSha: setShaOf(store), ids: [...ids], perCaseMs: o.perCaseMs, parallel: o.parallel };
  write0600(slicePath(store), JSON.stringify(f, null, 2) + '\n');
  return f;
}

/** The frozen slice as cases of the train half; an id that is not a train case (held, gone) is refused. */
export function readGateSlice(store: string, train: readonly Case[]): Case[] {
  const p = slicePath(store);
  if (!existsSync(p)) throw new Error(`${p} does not exist: freeze the gate slice first (gate.ts --freeze-slice).`);
  const f = JSON.parse(readFileSync(p, 'utf-8')) as GateSliceFile;
  if (train.some((c) => c.half !== 'train')) throw new HeldCaseRefused('readGateSlice: the cases handed in must be train cases only');
  const byId = new Map(train.map((c) => [c.id, c]));
  const missing = f.ids.filter((id) => !byId.has(id));
  if (missing.length) throw new HeldCaseRefused(`the frozen gate slice names ${missing.length} case(s) that are not train cases (${missing.slice(0, 3).join(', ')}): the slice is train only (D8)`);
  return f.ids.map((id) => byId.get(id)!);
}

const r4 = (x: number | null): number | null => (x === null ? null : Math.round(x * 10_000) / 10_000);

/** The public receipt's kinds: numbers only, the candidate's means over its runs. */
export function receiptKinds(rows: readonly ScoreRow[]): Partial<Record<KindName, ReceiptKind>> {
  const out: Partial<Record<KindName, ReceiptKind>> = {};
  for (const [kind, m] of meanRows(rows)) {
    out[kind] = { cases: m.cases, mustArrive: r4(m.values.mustArrive), skillNamed: r4(m.values.skillNamed), zeroRecall: r4(m.values.zeroRecall), precision: r4(m.values.precision) };
  }
  return out;
}

export interface GateOptions {
  candidate: string;
  /** A tree; omitted = the installed package. */
  reference?: string;
  runs?: number;
  parallel?: number;
  capUsd?: number;
  confirm: boolean;
  store?: string;
  publicPath?: string;
  /** Injected in tests. */
  builds?: { candidate: Build; reference: Build };
  cloneOf?: TurnClone;
  replayOptions?: Omit<ReplayOptions, 'guard' | 'store' | 'shape'>;
  ledger?: string;
  log?: (s: string) => void;
}

export interface GateResult {
  verdict: 'pass' | 'fail';
  comparison: Comparison;
  receipt: string;
  publicReceipt: string;
  digest: string;
  spendUsd: number;
}

const rowsOf = (rows: readonly ReplayRow[], b: Build, run: number): ReplayRow[] => rows.filter((r) => r.identity === buildIdentity(b) && r.build === b.id && r.run === run);

export async function runGate(o: GateOptions): Promise<GateResult | null> {
  const log = o.log ?? ((s: string) => console.log(s));
  const store = o.store ?? storeRoot();
  const baseline = readBaseline(store);
  const train = readCases(store, { half: 'train', caller: 'gate' });
  const slice = readGateSlice(store, train);
  const setSha = setShaOf(store);
  if (baseline.setSha !== setSha) log(`note: the baseline was measured on set ${baseline.setSha.slice(0, 12)}, the set is now ${setSha.slice(0, 12)}`);
  // The judge reads each candidate's "needed when" lines. The gate reads the exam's frozen copy, never the
  // live store that sleep rewrites (1 Dec: a rewrite between two gate runs flipped a verdict with no code
  // change), and binds its sha into the private receipt.
  const whenDir = frozenWhenLinesDir(store);
  const whenSha = whenLinesShaOf(whenDir);
  if (!whenSha) throw new WhenLinesNotFrozen(`${whenDir} holds no freeze: freeze the needed-when lines first (gate.ts --freeze-when-lines).`);
  // Every slice vault must be in the freeze (frozen, or recorded as having no store): a vault the slice
  // gained after the freeze would otherwise be judged without its lines, silently.
  const frozenVaults = frozenWhenVaults(whenDir) ?? {};
  const unfrozen = [...new Set(slice.map((c) => c.vault))].filter((v) => !(v in frozenVaults));
  if (unfrozen.length) throw new WhenLinesNotFrozen(`the needed-when freeze does not cover the slice vault(s) ${unfrozen.join(', ')}: freeze again (gate.ts --freeze-when-lines).`);
  // Pinned judge answers (shim step 7), one folder per frozen exam: a new set or a new freeze samples afresh.
  const pinned = join(store, 'judge-pinned', `${setSha.slice(0, 16)}-${whenSha.slice(0, 16)}`);
  const sliceFile = readGateSliceFile(store);
  const spread: Spread = sliceFile?.spread ?? baseline.spread;
  if (sliceFile?.spread) log(`gate: tolerance = B's spread on the slice itself (from ${sliceFile.spreadFrom ?? '?'})`);
  const runs = o.runs ?? 2;
  const turns = slice.reduce((s, c) => s + 1 + (c.kinds.includes('long-session') ? c.prior.length : 0), 0);

  const guard = new SpendGuard({ script: 'bench-gate', capUsd: o.capUsd ?? 6, ledger: o.ledger ?? join(store, 'spend.jsonl'), confirm: o.confirm, log });
  guard.announce(turns * 2 * runs, 0.004, TURN_MAX_USD, `gate slice ${slice.length} train cases x 2 builds x ${runs} runs, interleaved`);
  if (!o.confirm) return null;

  const candidate = o.builds?.candidate ?? await buildOf(o.candidate, { store });
  if (!isTreeBuild(candidate)) throw new Error('the candidate must be a tree build (buildOf): the receipt binds a commit and a memory hash');
  const reference = o.builds?.reference ?? (o.reference ? await buildOf(o.reference, { store }) : pinnedBuild(store));
  log(`gate: candidate ${candidate.id} (${candidate.memoryHash.slice(0, 12)}) against ${reference.id}`);

  const options = { pinned, whenLinesFrozen: whenDir, ...(o.replayOptions ?? {}) };
  const journal = journalPath(store, [setSha, whenSha, candidate.id, buildIdentity(candidate), reference.id, buildIdentity(reference), runs, slice.map((c) => c.id)]);
  const rows = await replayRuns({ journal, builds: [reference, candidate], cases: slice, runs, guard, store, parallel: o.parallel ?? 4, ...(o.cloneOf ? { cloneOf: o.cloneOf } : {}), options, log });
  const pinnedCalls = rows.reduce((s, r) => s + (r.reusedCalls ?? 0), 0);
  if (pinnedCalls) log(`gate: ${pinnedCalls} judge call(s) met an input already answered in the same run index and got that answer (pinned)`);
  // Paired: a case a hook failed on in any run of either build leaves every metric of both (problems still gate).
  const skip = unpaired(slice, [reference, candidate].flatMap((b) => Array.from({ length: runs }, (_, r) => rowsOf(rows, b, r))));
  if (skip.size) log(`gate: ${skip.size} case(s) left out of the metrics of both builds (a problem row in some run): ${[...skip].join(', ')}`);
  const score = (b: Build): ScoreRow[] => Array.from({ length: runs }, (_, r) => scoreBuild({ build: b, half: 'train', run: r, cases: slice, rows: rowsOf(rows, b, r), skip })).flat();
  const candRows = score(candidate);
  const refRows = score(reference);
  const comparison = compareRuns({ build: candidate, rows: candRows }, { build: reference, rows: refRows }, spread);
  const npm = rows.reduce((s, r) => s + r.npmCalls, 0);
  if (npm > 0) comparison.failures.push(`the recording npm was called ${npm} time(s): a replayed hook tried to install software`);
  comparison.pass = comparison.failures.length === 0;
  const verdict: 'pass' | 'fail' = comparison.pass ? 'pass' : 'fail';
  const spendUsd = guard.runTotal();

  const refRoot = rootOfBuild(reference);
  const refVersion = (isTreeBuild(reference) ? packageVersion(refRoot) : (reference as { version?: string }).version ?? packageVersion(refRoot)) || '0.0.0';
  const refEntry = entryShaOf(refRoot);
  const at = new Date().toISOString();
  const priv = {
    version: 1, at, verdict,
    memoryHash: candidate.memoryHash, commit: candidate.commit,
    candidate: { id: candidate.id, identity: buildIdentity(candidate) },
    reference: { id: reference.id, identity: buildIdentity(reference), version: refVersion, entrySha: refEntry },
    setSha, whenSha, slice: slice.map((c) => c.id), runs, spread,
    scores: { candidate: candRows, reference: refRows },
    verdicts: comparison.verdicts, failures: comparison.failures,
    rows, spendUsd,
  };
  const text = JSON.stringify(priv, null, 2) + '\n';
  const rp = receiptPath(store, candidate.memoryHash);
  write0600(rp, text);
  const digest = sha256(text);

  const pub: PublicReceipt = validatePublicReceipt({
    memoryHash: candidate.memoryHash,
    commit: candidate.commit,
    verdict,
    at,
    setSha,
    reference: { version: refVersion, entrySha: refEntry },
    digest,
    kinds: receiptKinds(candRows),
    spendUsd: Math.round(spendUsd * 100) / 100,
  });
  const pp = o.publicPath ?? PUBLIC_RECEIPT;
  write0600(pp, JSON.stringify(pub, null, 2) + '\n');

  // A verdict was written: the next gate of the same inputs measures again.
  rmSync(journal, { force: true });

  log(`gate ${verdict}: ${slice.length} cases x ${runs} runs, booked $${spendUsd.toFixed(2)}`);
  for (const f of comparison.failures) log(`  worse: ${f}`);
  const all = meanRows(candRows).get('all');
  if (all) log(`  candidate all: must-arrive ${fmtShare(all.values.mustArrive)}, skill-named ${fmtShare(all.values.skillNamed)}, zero-recall ${fmtShare(all.values.zeroRecall)}`);
  log(`  private receipt ${rp}\n  public receipt ${pp}`);
  return { verdict, comparison, receipt: rp, publicReceipt: pp, digest, spendUsd };
}

const fmtShare = (x: number | null): string => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);

async function main(): Promise<void> {
  const a = new Args();
  const store = storeRoot();
  if (a.has('freeze-slice')) {
    const train = readCases(store, { half: 'train', caller: 'gate-freeze' });
    const per = a.num('per-case-ms', DEFAULT_PER_CASE_MS);
    const parallel = a.num('parallel', 4);
    const ids = buildGateSlice(train, { perCaseMs: per, parallel, budgetMs: a.num('budget-min', GATE_BUDGET_MS / 60_000) * 60_000 });
    const f = freezeGateSlice(store, ids, { perCaseMs: per, parallel });
    console.log(`gate slice frozen: ${f.ids.length} train cases (${ids.filter((id) => isIncident(train.find((c) => c.id === id)!)).length} incident, ${train.filter(isCorrection).length} owner corrections) -> ${slicePath(store)}`);
    return;
  }
  if (a.has('freeze-when-lines')) {
    const train = readCases(store, { half: 'train', caller: 'gate-freeze' });
    const vaults = readGateSlice(store, train).map((c) => c.vault);
    const f = freezeWhenLines(frozenWhenLinesDir(store), vaults);
    for (const [v, st] of Object.entries(f.vaults)) console.log(`  ${v}: ${st === 'frozen' ? 'frozen' : 'NO STORE (its cases judge without needed-when lines, as live)'}`);
    console.log(`needed-when lines frozen: sha ${f.sha.slice(0, 16)} -> ${frozenWhenLinesDir(store)} (pinned judge answers start afresh under this sha)`);
    return;
  }
  const candidate = a.str('candidate');
  if (!candidate) { console.error('usage: gate.ts --candidate <tree> [--reference <tree>] [--runs 2] [--parallel 4] [--cap 6] [--confirm] | --freeze-slice | --freeze-when-lines'); process.exit(2); }
  const r = await runGate({
    candidate, ...(a.has('reference') ? { reference: a.str('reference') } : {}),
    runs: a.num('runs', 2), parallel: a.num('parallel', 4), capUsd: a.num('cap', 6), confirm: a.has('confirm'),
    ...(a.has('public') ? { publicPath: a.str('public') } : {}),
  });
  if (r && r.verdict === 'fail') process.exitCode = 1;
}

if (isMain(import.meta.url)) main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
