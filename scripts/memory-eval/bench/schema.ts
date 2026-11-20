// The ONLY shapes that cross lanes in the bench-202611 exam (plan hafiza-en-iyi C1, C5, C6, C8), each
// with a validator, plus the one reader of the case set.
//
// Exports (stable, W2 lanes import them by these names):
//   types     Case, Expect, ExpectFile, Source, FileState, Surface, Host, KindName, Prior, Evidence,
//             Delivered, DeliveredFile, PeerFile, JudgedState, ShimRecord, Problem,
//             ScoreRow, Ratio, PublicReceipt, ReceiptKind, Clone, TurnClone, Build, TreeBuild, InstalledBuild
//   consts    KIND_NAMES, SURFACES, HOSTS, SOURCES, FILE_STATES, RECEIPT_KEYS, RECEIPT_KIND_KEYS, PATTERNS
//   validate  validateCase, validateDelivered, validateScoreRow, validatePublicReceipt (each throws
//             SchemaError with every problem it found, or returns its input typed); isProblem
//   case sha  caseSha(c), sealCase(c)
//   identity  buildIdentity(b), sameBuild(a, b)
//   set IO    readCases(store, { half, caller, close? })   THE reader: half 'held' (or 'all') only with
//                                                         close: true; every held id it returns is appended
//                                                         to <store>/held-reads.log with caller and time
//             writeCases(store, cases)                     the freeze step's writer (not a read, not logged)
//             relabelCases(store, fn)                      labelling in the freeze step: rewrites cases in
//                                                         place, returns only a count (labelling is not
//                                                         measuring, so it is not logged)
//             heldReads(store)                             the log's rows (criterion 25)
//
// Owner data never enters the repo: these are types and code only.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { append0600, sha256, stableJson, write0600 } from '../lib.js';

export class SchemaError extends Error {
  constructor(readonly what: string, readonly problems: string[]) {
    super(`${what}: ${problems.join('; ')}`);
  }
}

// ─── C1 Case ────────────────────────────────────────────────────────────────

export const SURFACES = ['owner', 'super', 'member', 'child', 'dispatch', 'machine'] as const;
export type Surface = typeof SURFACES[number];
export const HOSTS = ['claude', 'codex'] as const;
export type Host = typeof HOSTS[number];
export const SOURCES = ['incident', 'trace', 'legacy'] as const;
export type Source = typeof SOURCES[number];
/** D5 labels; `later-state` = edited after the turn with no history to roll it back (reported only). */
export const FILE_STATES = ['exact', 'edited-after', 'commit-version', 'later-state'] as const;
export type FileState = typeof FILE_STATES[number];

/**
 * C2 kind names (fixed: the public receipt's `kinds` keys are these and nothing else). The surfaces
 * and hosts are kinds too; `all` is the whole half.
 */
export const KIND_NAMES = [
  'all',
  'agenda', 'quote', 'card', 'task-ref', 'picture', 'voice', 'telegram', 'short', 'entity',
  'skill', 'rule', 'long-session', 'peer', 'tr', 'tr-ascii', 'en', 'silence', 'machine', 'agent-search',
  'owner', 'super', 'member', 'child', 'dispatch',
  'claude', 'codex',
] as const;
export type KindName = typeof KIND_NAMES[number];

export interface Prior { text: string; at: string; /** A SessionStart (startup, clear, compact) ran before it. */ start: boolean }

export interface ExpectFile {
  /** Path relative to the vault's `_dream_context/`. */
  rel: string;
  vault: string;
  /** 2 needed to act correctly (a must), 1 helped, 0 incidental. */
  grade: 0 | 1 | 2;
  source: Source;
  state: FileState;
  /** Whether the live hook had delivered it on that turn; null when unknown. */
  deliveredLive: boolean | null;
}

export interface Expect {
  files: ExpectFile[];
  skills: Array<{ name: string; source: Source }>;
  rules: Array<{ id: string; source: Source }>;
  silence: boolean;
  never: { modelCall: boolean; peerFiles: boolean };
}

export interface Evidence { source: Source; kind: string; ref: string; note?: string }

export interface Case {
  id: string;
  half: 'train' | 'held';
  vault: string;
  host: Host;
  surface: Surface;
  /** ISO time of the turn (UTC). */
  at: string;
  session: string;
  turnIndex: number;
  /** Exactly the text the hook received as `prompt` (all text blocks of the user line, wrappers intact). */
  raw: string;
  /** The session's earlier prompts since the last session start or compaction. */
  prior: Prior[];
  /** The surface profile name the turn ran under (surface-env.ts). */
  env: string;
  kinds: KindName[];
  expect: Expect;
  evidence: Evidence[];
  /** False when any must file is `later-state`. */
  headline: boolean;
  /** sha256 of the case without this field (caseSha). */
  sha: string;
}

export const PATTERNS = {
  hex64: /^[0-9a-f]{64}$/,
  hex40: /^[0-9a-f]{40}$/,
  iso: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/,
  semver: /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
} as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const oneOf = <T extends string>(xs: readonly T[], v: unknown): v is T => typeof v === 'string' && (xs as readonly string[]).includes(v);

export function caseSha(c: Omit<Case, 'sha'> | Case): string {
  const { sha: _drop, ...rest } = c as Case;
  return sha256(stableJson(rest));
}

export function sealCase(c: Omit<Case, 'sha'>): Case {
  return { ...(c as Case), sha: caseSha(c) };
}

export function validateCase(x: unknown): Case {
  const p: string[] = [];
  if (!isObj(x)) throw new SchemaError('case', ['not an object']);
  const id = isStr(x.id) ? x.id : '?';
  if (!isNonEmpty(x.id)) p.push('id');
  if (x.half !== 'train' && x.half !== 'held') p.push('half');
  if (!isNonEmpty(x.vault)) p.push('vault');
  if (!oneOf(HOSTS, x.host)) p.push('host');
  if (!oneOf(SURFACES, x.surface)) p.push('surface');
  if (!isStr(x.at) || !PATTERNS.iso.test(x.at)) p.push('at (ISO UTC)');
  if (!isNonEmpty(x.session)) p.push('session');
  if (!isInt(x.turnIndex)) p.push('turnIndex');
  if (!isStr(x.raw)) p.push('raw');
  if (!Array.isArray(x.prior) || !x.prior.every((r) => isObj(r) && isStr(r.text) && isStr(r.at) && isBool(r.start))) p.push('prior');
  if (!isStr(x.env)) p.push('env');
  if (!Array.isArray(x.kinds) || !x.kinds.every((k) => oneOf(KIND_NAMES, k))) p.push('kinds');
  if (!Array.isArray(x.evidence) || !x.evidence.every((e) => isObj(e) && oneOf(SOURCES, e.source) && isStr(e.kind) && isStr(e.ref))) p.push('evidence');
  if (!isBool(x.headline)) p.push('headline');
  if (!isStr(x.sha) || !PATTERNS.hex64.test(x.sha)) p.push('sha');
  const e = x.expect;
  if (!isObj(e)) p.push('expect');
  else {
    if (!Array.isArray(e.files) || !e.files.every((f) => isObj(f) && isNonEmpty(f.rel) && isNonEmpty(f.vault) && (f.grade === 0 || f.grade === 1 || f.grade === 2)
      && oneOf(SOURCES, f.source) && oneOf(FILE_STATES, f.state) && (f.deliveredLive === null || isBool(f.deliveredLive)))) p.push('expect.files');
    if (!Array.isArray(e.skills) || !e.skills.every((s) => isObj(s) && isNonEmpty(s.name) && oneOf(SOURCES, s.source))) p.push('expect.skills');
    if (!Array.isArray(e.rules) || !e.rules.every((r) => isObj(r) && isNonEmpty(r.id) && oneOf(SOURCES, r.source))) p.push('expect.rules');
    if (!isBool(e.silence)) p.push('expect.silence');
    if (!isObj(e.never) || !isBool(e.never.modelCall) || !isBool(e.never.peerFiles)) p.push('expect.never');
  }
  if (p.length === 0) {
    const c = x as unknown as Case;
    const any = c.expect.files.length > 0 || c.expect.skills.length > 0 || c.expect.rules.length > 0 || c.expect.silence || c.expect.never.modelCall;
    if (!any) p.push('no expectation at all: not a case');
    const laterMust = c.expect.files.some((f) => f.grade === 2 && f.state === 'later-state');
    if (laterMust && c.headline) p.push('headline must be false: a must file is later-state');
    if (caseSha(c) !== c.sha) p.push('sha does not match the case');
  }
  if (p.length) throw new SchemaError(`case ${id}`, p);
  return x as unknown as Case;
}

// ─── C4 Clone ───────────────────────────────────────────────────────────────

export interface Clone {
  /** The case's brain folder copy (holds `_dream_context/`), inside the store. */
  dir: string;
  /** A stand-in linked repo folder (project skills + link record), or null when the session ran in the vault. */
  repoDir: string | null;
  /** The worst D5 label of the case's must files; null when it has none. */
  label: FileState | null;
}

/** W2 L1 exports `turnClone` of this type from snapshot.ts; replay.ts and gate.ts load it by dynamic import. */
export type TurnClone = (c: Case) => Promise<Clone>;

// ─── C5 Build ───────────────────────────────────────────────────────────────

/** Made only by buildOf(tree): built from that tree, its commit and memory hash stamped. */
export interface TreeBuild { id: string; dist: string; commit: string; memoryHash: string }
/** Made only by installedBuild(): the installed package; its entry sha is re-read before every run. */
export interface InstalledBuild { id: string; dist: string; entrySha: string }
export type Build = TreeBuild | InstalledBuild;

export const isTreeBuild = (b: Build): b is TreeBuild => 'commit' in b && 'memoryHash' in b;

/** The identity a result row carries: `tree:<commit>:<memoryHash>` or `installed:<entrySha>`. */
export function buildIdentity(b: Build): string {
  return isTreeBuild(b) ? `tree:${b.commit}:${b.memoryHash}` : `installed:${b.entrySha}`;
}

export const sameBuild = (a: Build, b: Build): boolean => a.id === b.id && buildIdentity(a) === buildIdentity(b);

// ─── C5 Delivered ───────────────────────────────────────────────────────────

/** One call the `claude` shim forwarded (W2 L2 writes it; it holds no environment and no header). */
export interface ShimRecord {
  at: string;
  /** The argv the hook gave the shim (forwarded unchanged). */
  argv: string[];
  /** The prompt the hook sent on stdin. */
  prompt: string;
  usd: number;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  outcome: 'answered' | 'failed' | 'timeout' | 'refused';
  /** Containment flags the call carried (`--tools`, `--strict-mcp-config`, …), for the record. */
  containment: string[];
}

export interface DeliveredFile { rel: string; vault: string; form: 'full' | 'line' }
export interface PeerFile { rel: string; vault: string }
/** `absent`: the build made no judge call on this turn (not applicable). */
export type JudgedState = 'picked' | 'none' | 'late' | 'unusable' | 'absent';

export interface Delivered {
  /** The build got its input as nothing (over LOST_INPUT_BYTES before c47829827) and printed nothing. */
  lostInput?: true;
  files: DeliveredFile[];
  skills: string[];
  rules: string[];
  patterns: string[];
  peerFiles: PeerFile[];
  /** The recall block's label (`— Memory recall (<label>, top N) —`), or null with no block. */
  recallHeader: string | null;
  modelCalls: number;
  judged: JudgedState;
  /** The files the judge was shown; null when no judge call (not applicable). */
  candidates: string[] | null;
  /** Whether the turn's topic reached the judge's input; null when no judge call or no topic. */
  judgeInputHasTopic: boolean | null;
  /** Characters of the text the model reads. */
  chars: number;
  ms: number;
  /** Sum of the judge calls' durations; null when no judge call. */
  judgeMs: number | null;
  usd: number;
  exit: number;
}

export interface Problem { problem: string }
export const isProblem = (v: Delivered | Problem): v is Problem => 'problem' in v;

export function validateDelivered(x: unknown): Delivered {
  const p: string[] = [];
  if (!isObj(x)) throw new SchemaError('delivered', ['not an object']);
  if (!Array.isArray(x.files) || !x.files.every((f) => isObj(f) && isNonEmpty(f.rel) && isNonEmpty(f.vault) && (f.form === 'full' || f.form === 'line'))) p.push('files');
  for (const k of ['skills', 'rules', 'patterns'] as const) if (!Array.isArray(x[k]) || !(x[k] as unknown[]).every(isNonEmpty)) p.push(k);
  if (!Array.isArray(x.peerFiles) || !x.peerFiles.every((f) => isObj(f) && isNonEmpty(f.rel) && isNonEmpty(f.vault))) p.push('peerFiles');
  if (!(x.recallHeader === null || isStr(x.recallHeader))) p.push('recallHeader');
  if (!isInt(x.modelCalls)) p.push('modelCalls');
  if (!oneOf(['picked', 'none', 'late', 'unusable', 'absent'] as const, x.judged)) p.push('judged');
  if (!(x.candidates === null || (Array.isArray(x.candidates) && x.candidates.every(isStr)))) p.push('candidates');
  if (!(x.judgeInputHasTopic === null || isBool(x.judgeInputHasTopic))) p.push('judgeInputHasTopic');
  if (!isInt(x.chars)) p.push('chars');
  if (!isNum(x.ms) || x.ms < 0) p.push('ms');
  if (!(x.judgeMs === null || (isNum(x.judgeMs) && x.judgeMs >= 0))) p.push('judgeMs');
  if (!isNum(x.usd) || x.usd < 0) p.push('usd');
  if (!Number.isInteger(x.exit)) p.push('exit');
  if (p.length === 0 && x.judged === 'absent' && (x.candidates !== null || x.judgeInputHasTopic !== null || x.judgeMs !== null)) p.push('a turn with no judge call has no judge fields');
  if (p.length) throw new SchemaError('delivered', p);
  return x as unknown as Delivered;
}

// ─── C6 score row ───────────────────────────────────────────────────────────

/** hit over of; null where the metric is not applicable to the build (D11). */
export interface Ratio { hit: number; of: number }

export interface ScoreRow {
  /** Build.id and buildIdentity(build): compare.ts refuses rows of another identity. */
  build: string;
  identity: string;
  half: 'train' | 'held';
  kind: KindName;
  /** Which run of this build (0-based); the spread is taken over runs. */
  run: number;
  cases: number;
  /** Fewer than 20 cases: reported with a mark, never gates alone (D3). */
  lowSample: boolean;
  mustArrive: Ratio | null;
  allMustCases: Ratio | null;
  zeroRecall: Ratio | null;
  precision: Ratio | null;
  unlabelledShare: Ratio | null;
  skillNamed: Ratio | null;
  ruleArrived: Ratio | null;
  violations: { silenceFiles: number; machineCalls: number; peerLeaks: number };
  candidateCoverage: Ratio | null;
  topicInJudgeInput: Ratio | null;
  costPerTurnUsd: number | null;
  latencyMs: { p50: number; p90: number } | null;
  problems: number;
}

const RATIO_KEYS = ['mustArrive', 'allMustCases', 'zeroRecall', 'precision', 'unlabelledShare', 'skillNamed', 'ruleArrived', 'candidateCoverage', 'topicInJudgeInput'] as const;
const isRatio = (v: unknown): boolean => v === null || (isObj(v) && isInt(v.hit) && isInt(v.of) && (v.hit as number) <= (v.of as number));

export function validateScoreRow(x: unknown): ScoreRow {
  const p: string[] = [];
  if (!isObj(x)) throw new SchemaError('score row', ['not an object']);
  if (!isNonEmpty(x.build)) p.push('build');
  if (!isStr(x.identity) || !/^(tree:[0-9a-f]{40}:[0-9a-f]{64}|installed:[0-9a-f]{64})$/.test(x.identity)) p.push('identity');
  if (x.half !== 'train' && x.half !== 'held') p.push('half');
  if (!oneOf(KIND_NAMES, x.kind)) p.push('kind');
  if (!isInt(x.run)) p.push('run');
  if (!isInt(x.cases)) p.push('cases');
  if (!isBool(x.lowSample)) p.push('lowSample');
  for (const k of RATIO_KEYS) if (!isRatio(x[k])) p.push(k);
  const v = x.violations;
  if (!isObj(v) || !isInt(v.silenceFiles) || !isInt(v.machineCalls) || !isInt(v.peerLeaks)) p.push('violations');
  if (!(x.costPerTurnUsd === null || (isNum(x.costPerTurnUsd) && x.costPerTurnUsd >= 0))) p.push('costPerTurnUsd');
  if (!(x.latencyMs === null || (isObj(x.latencyMs) && isNum(x.latencyMs.p50) && isNum(x.latencyMs.p90)))) p.push('latencyMs');
  if (!isInt(x.problems)) p.push('problems');
  if (p.length) throw new SchemaError('score row', p);
  return x as unknown as ScoreRow;
}

// ─── C8 public receipt ──────────────────────────────────────────────────────

/** Per kind: numbers only; a share is in [0, 1]; null = not applicable to the measured build. */
export interface ReceiptKind { cases: number; mustArrive: number | null; skillNamed: number | null; zeroRecall: number | null; precision: number | null }

export interface PublicReceipt {
  memoryHash: string;
  commit: string;
  verdict: 'pass' | 'fail';
  at: string;
  setSha: string;
  reference: { version: string; entrySha: string };
  digest: string;
  kinds: Partial<Record<KindName, ReceiptKind>>;
  spendUsd: number;
}

/** The closed key sets (check-memory-gate.mjs mirrors them; a drift test keeps both equal). */
export const RECEIPT_KEYS = ['memoryHash', 'commit', 'verdict', 'at', 'setSha', 'reference', 'digest', 'kinds', 'spendUsd'] as const;
export const RECEIPT_REFERENCE_KEYS = ['version', 'entrySha'] as const;
export const RECEIPT_KIND_KEYS = ['cases', 'mustArrive', 'skillNamed', 'zeroRecall', 'precision'] as const;

const closedKeys = (o: Obj, keys: readonly string[], where: string, p: string[]): void => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) p.push(`${where}: unknown key ${JSON.stringify(k).slice(0, 40)}`);
  for (const k of keys) if (!(k in o)) p.push(`${where}: missing ${k}`);
};
const share = (v: unknown): boolean => v === null || (isNum(v) && v >= 0 && v <= 1);

/** SG8: only the closed key set, every string pinned to its pattern; no vault name, path or text can fit. */
export function validatePublicReceipt(x: unknown): PublicReceipt {
  const p: string[] = [];
  if (!isObj(x)) throw new SchemaError('receipt', ['not an object']);
  closedKeys(x, RECEIPT_KEYS, 'receipt', p);
  if (!isStr(x.memoryHash) || !PATTERNS.hex64.test(x.memoryHash)) p.push('memoryHash (64 hex)');
  if (!isStr(x.commit) || !PATTERNS.hex40.test(x.commit)) p.push('commit (40 hex)');
  if (x.verdict !== 'pass' && x.verdict !== 'fail') p.push('verdict');
  if (!isStr(x.at) || !PATTERNS.iso.test(x.at)) p.push('at (ISO date)');
  if (!isStr(x.setSha) || !PATTERNS.hex64.test(x.setSha)) p.push('setSha (64 hex)');
  if (!isStr(x.digest) || !PATTERNS.hex64.test(x.digest)) p.push('digest (64 hex)');
  if (!isNum(x.spendUsd) || x.spendUsd < 0) p.push('spendUsd');
  const r = x.reference;
  if (!isObj(r)) p.push('reference');
  else {
    closedKeys(r, RECEIPT_REFERENCE_KEYS, 'reference', p);
    if (!isStr(r.version) || !PATTERNS.semver.test(r.version)) p.push('reference.version (semver)');
    if (!isStr(r.entrySha) || !PATTERNS.hex64.test(r.entrySha)) p.push('reference.entrySha (64 hex)');
  }
  const k = x.kinds;
  if (!isObj(k)) p.push('kinds');
  else {
    for (const [name, v] of Object.entries(k)) {
      if (!oneOf(KIND_NAMES, name)) { p.push(`kinds: unknown kind ${JSON.stringify(name).slice(0, 40)}`); continue; }
      if (!isObj(v)) { p.push(`kinds.${name}`); continue; }
      closedKeys(v, RECEIPT_KIND_KEYS, `kinds.${name}`, p);
      if (!isInt(v.cases)) p.push(`kinds.${name}.cases`);
      for (const m of ['mustArrive', 'skillNamed', 'zeroRecall', 'precision'] as const) if (!share(v[m])) p.push(`kinds.${name}.${m}`);
    }
  }
  if (p.length) throw new SchemaError('receipt', p);
  return x as unknown as PublicReceipt;
}

// ─── the set reader ─────────────────────────────────────────────────────────

export const casesPath = (store: string): string => join(store, 'cases.jsonl');
export const heldReadsPath = (store: string): string => join(store, 'held-reads.log');

export class HeldReadRefused extends Error {}

function readRaw(store: string): Case[] {
  const p = casesPath(store);
  if (!existsSync(p)) throw new Error(`${p} does not exist: freeze the set first.`);
  const out: Case[] = [];
  for (const line of readFileSync(p, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    out.push(validateCase(JSON.parse(line)));
  }
  return out;
}

/**
 * THE reader of the case set (D8). `half: 'train'` returns train cases. `held` or `all` refuse unless
 * `close: true` (the close of W4 reads held once); every held id returned is appended to
 * `<store>/held-reads.log` as `<ISO time>\t<caller>\t<id>` before the cases are handed back.
 */
export function readCases(store: string, o: { half: 'train' | 'held' | 'all'; caller: string; close?: boolean }): Case[] {
  if (!o.caller || /[\t\n]/.test(o.caller)) throw new Error('readCases: name the caller (one line, no tab)');
  if (o.half !== 'train' && o.close !== true) {
    throw new HeldReadRefused(`readCases: the held half is read only at the close (pass close: true); ${o.caller} asked for '${o.half}'.`);
  }
  const all = readRaw(store);
  const out = o.half === 'all' ? all : all.filter((c) => c.half === o.half);
  const held = out.filter((c) => c.half === 'held');
  if (held.length) {
    const at = new Date().toISOString();
    append0600(heldReadsPath(store), held.map((c) => `${at}\t${o.caller}\t${c.id}`).join('\n'));
  }
  return out;
}

/** The held-read log's rows (criterion 25: the close shows no earlier read). */
export function heldReads(store: string): Array<{ at: string; caller: string; id: string }> {
  const p = heldReadsPath(store);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf-8').split('\n').filter(Boolean).map((l) => { const [at, caller, id] = l.split('\t'); return { at: at!, caller: caller!, id: id! }; });
}

/** The freeze step's writer: every case validated (sha included) before anything is written. */
export function writeCases(store: string, cases: readonly Case[]): void {
  const ids = new Set<string>();
  for (const c of cases) {
    validateCase(c);
    if (ids.has(c.id)) throw new SchemaError(`case ${c.id}`, ['duplicate id']);
    ids.add(c.id);
  }
  write0600(casesPath(store), cases.map((c) => JSON.stringify(c)).join('\n') + (cases.length ? '\n' : ''));
}

/**
 * Labelling in the freeze step (D4): `fn` gets each case (train and held) and returns it relabelled
 * (resealed here). Returns only how many changed: labelling is not measuring, so it is not logged and
 * hands no case back to the caller.
 */
export function relabelCases(store: string, fn: (c: Case) => Omit<Case, 'sha'> | Case): number {
  const all = readRaw(store);
  let changed = 0;
  const next = all.map((c) => {
    const n = sealCase(fn(structuredClone(c)));
    if (n.sha !== c.sha) changed++;
    return n;
  });
  writeCases(store, next);
  return changed;
}
