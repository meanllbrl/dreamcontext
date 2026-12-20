// The freeze step (plan hafiza-en-iyi D3, D5, D8, criterion 16): from the miner's drafts to the frozen
// case set every later run compares on.
//
//   vite-node --script scripts/memory-eval/bench/freeze.ts --select [--seed bench-202611] [--per-kind 145] [--train-sessions a,b]
//   vite-node --script scripts/memory-eval/bench/hindsight.ts --label --confirm        (grades the selected candidates)
//   vite-node --script scripts/memory-eval/bench/freeze.ts --write
//
// --select  splits by SESSION 60/40 (seeded, stratified by each session's rarest kind; legacy keeps its own
//           half, sealed -> held; Doc's cases and --train-sessions are train by rule), then samples: every
//           incident and legacy draft enters; trace drafts enter per kind until the kind holds --per-kind
//           drafts (97 cases give a 95% interval of at most +-10 points at p = 0.5; the default 145 leaves room
//           for drafts whose candidates the labeller grades below must), or all when fewer exist, picked
//           round-robin over vault x ISO week strata in a seeded order. Writes <store>/selected.json.
// --write   builds a Case per selected draft: graded files (legacy grades, incident files from the
//           correction pass, trace candidates with the labeller's grade; ungraded candidates are dropped),
//           each file's D5 label at the turn, kinds, `never`, `headline`; writes <store>/cases.jsonl through
//           schema.writeCases and <store>/set.json: a sha for every input and case, the coverage table
//           (kind x vault x source x half), headline and reported-only counts, the labeller's kappa, and every
//           kind of the brief with no case and why. Prints the same tables. $0.
//
// Exports (stable): splitSessions, selectDrafts, caseOf, coverage, emptyKinds, buildSet, FrozenSet,
// setPath, PER_KIND_DEFAULT, NEED_FOR_CI.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Args, isMain, sha256, sha256File, stableJson, write0600 } from '../lib.js';
import { kindsOf, type KindContext } from './kinds.js';
import { draftsPath, readDrafts, seededShuffle, selectedPath, type Draft, type Selected } from './mine.js';
import { storePaths } from './paths.js';
import { KIND_NAMES, sealCase, writeCases, type Case, type ExpectFile, type FileState, type KindName, type Source } from './schema.js';
import { hasSnapshotAfter, readS2, s2ManifestPath, turnStates } from './snapshot.js';
import { surfaceProfile } from './surface-env.js';

export const PER_KIND_DEFAULT = 145;
/** Cases for a 95% interval of at most +-10 points at p = 0.5: ceil((1.96 * 0.5 / 0.10)^2). */
export const NEED_FOR_CI = 97;
export const TRAIN_SHARE = 0.6;
/** Kinds the sampler fills (the whole half `all` is not a stratum). */
const SAMPLE_KINDS: readonly KindName[] = KIND_NAMES.filter((k) => k !== 'all');

export const setPath = (store: string): string => join(store, 'set.json');
const labelsFile = (store: string): string => join(store, 'labels.jsonl');
const correctionsFile = (store: string): string => join(store, 'corrections.jsonl');
const labellerFile = (store: string): string => join(store, 'labeller.json');

const readJsonl = <T>(p: string): T[] => {
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf-8').split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l) as T]; } catch { return []; } });
};

// ─── kinds of a draft ───────────────────────────────────────────────────────

/** Other registered vault names stand for "a connected project" a turn may name. */
export function peerNamesOf(vault: string, all: readonly string[]): string[] { return all.filter((v) => v !== vault); }

/** A draft's kinds before grading (a candidate of another vault already marks it `peer`). */
export function provisionalKinds(d: Draft, vaults: readonly string[]): KindName[] {
  const files: ExpectFile[] = [
    ...d.files.map((f) => ({ rel: f.rel, vault: f.vault, grade: f.grade, source: f.source ?? 'legacy', state: f.state ?? 'exact', deliveredLive: null } as ExpectFile)),
    ...d.candidates.map((c) => ({ rel: c.rel, vault: c.vault, grade: 1, source: 'trace', state: 'exact', deliveredLive: c.deliveredLive } as ExpectFile)),
  ];
  return kindsOf(skeleton(d, files, d.skills, d.rules), ctxOf(d, vaults));
}

function ctxOf(d: Draft, vaults: readonly string[]): KindContext {
  return { images: d.images, sessionStartedAt: d.sessionStartedAt, peerNames: peerNamesOf(d.vault, vaults) };
}

function skeleton(d: Draft, files: ExpectFile[], skills: Case['expect']['skills'], rules: Case['expect']['rules']): Omit<Case, 'sha' | 'kinds'> {
  return {
    id: d.id, half: 'train', vault: d.vault, host: d.host, surface: d.surface, at: d.at, session: d.session, turnIndex: d.turnIndex,
    raw: d.raw, prior: d.prior, env: d.env,
    expect: { files, skills, rules, silence: d.silence, never: { modelCall: d.surface === 'machine', peerFiles: false } },
    evidence: d.evidence, headline: true,
  };
}

const sourcesOfDraft = (d: Draft): Set<Source> => new Set(d.evidence.map((e) => e.source));
const isPinned = (d: Draft): boolean => sourcesOfDraft(d).has('incident') || sourcesOfDraft(d).has('legacy');

// ─── split ──────────────────────────────────────────────────────────────────

/**
 * Sessions -> train | held. Pinned first: a session holding a legacy sealed case is held, one holding a
 * case pinned train (legacy train, Doc's, --train-sessions) is train (train wins a conflict, which is
 * reported). The rest: grouped by the rarest kind any of its drafts carries, each group shuffled with
 * the seed and cut at 60%, the rounding carried from group to group so the whole split stays at 60%.
 */
export function splitSessions(drafts: readonly Draft[], kindsOfDraft: ReadonlyMap<string, readonly KindName[]>, seed: string, forceTrain: ReadonlySet<string> = new Set()): { halves: Record<string, 'train' | 'held'>; conflicts: string[] } {
  const halves: Record<string, 'train' | 'held'> = {};
  const conflicts: string[] = [];
  const bySession = new Map<string, Draft[]>();
  for (const d of drafts) (bySession.get(d.session) ?? bySession.set(d.session, []).get(d.session)!).push(d);
  for (const [s, ds] of bySession) {
    const held = ds.some((d) => d.half === 'held');
    const train = forceTrain.has(s) || ds.some((d) => d.half === 'train');
    if (held && train) { conflicts.push(`session ${sha256(s).slice(0, 10)}: pinned held (legacy sealed) and train (by rule); kept train`); halves[s] = 'train'; }
    else if (held) halves[s] = 'held';
    else if (train) halves[s] = 'train';
  }
  const freq = new Map<KindName, number>();
  for (const d of drafts) for (const k of kindsOfDraft.get(d.id) ?? []) freq.set(k, (freq.get(k) ?? 0) + 1);
  const groups = new Map<string, string[]>();
  for (const [s, ds] of bySession) {
    if (halves[s]) continue;
    const ks = [...new Set(ds.flatMap((d) => kindsOfDraft.get(d.id) ?? []))].filter((k) => k !== 'all');
    const rare = ks.sort((a, b) => (freq.get(a)! - freq.get(b)!) || (a < b ? -1 : 1))[0] ?? 'all';
    (groups.get(rare) ?? groups.set(rare, []).get(rare)!).push(s);
  }
  let carry = 0;
  for (const g of [...groups.keys()].sort()) {
    const ss = seededShuffle([...groups.get(g)!].sort(), `${seed}:split:${g}`);
    const exact = ss.length * TRAIN_SHARE + carry;
    const n = Math.round(exact);
    carry = exact - n;
    ss.forEach((s, i) => { halves[s] = i < n ? 'train' : 'held'; });
  }
  return { halves, conflicts };
}

// ─── sample (D3) ────────────────────────────────────────────────────────────

/** The ISO week of a UTC instant (`2026-W46`). */
export function isoWeek(at: string): string {
  const d = new Date(at);
  const day = (d.getUTCDay() + 6) % 7;
  const th = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const y = th.getUTCFullYear();
  const w = 1 + Math.round(((th.getTime() - Date.UTC(y, 0, 4)) / 86_400_000 - 3 + ((new Date(Date.UTC(y, 0, 4)).getUTCDay() + 6) % 7)) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}

/**
 * Every incident and legacy draft, then trace drafts per kind (rarest kind first) until each kind holds
 * `perKind`, or all of them. Inside a kind, the pick goes round-robin over vault x week strata, each
 * stratum in a seeded order.
 */
export function selectDrafts(drafts: readonly Draft[], kindsOfDraft: ReadonlyMap<string, readonly KindName[]>, perKind: number, seed: string): string[] {
  const chosen = new Set<string>(drafts.filter(isPinned).map((d) => d.id));
  const count = new Map<KindName, number>();
  const bump = (id: string): void => { for (const k of kindsOfDraft.get(id) ?? []) count.set(k, (count.get(k) ?? 0) + 1); };
  for (const id of chosen) bump(id);
  const avail = new Map<KindName, number>();
  for (const d of drafts) for (const k of kindsOfDraft.get(d.id) ?? []) avail.set(k, (avail.get(k) ?? 0) + 1);
  const order = SAMPLE_KINDS.filter((k) => (avail.get(k) ?? 0) > 0).sort((a, b) => (avail.get(a)! - avail.get(b)!) || (a < b ? -1 : 1));
  for (const k of order) {
    if ((count.get(k) ?? 0) >= perKind) continue;
    const pool = drafts.filter((d) => !chosen.has(d.id) && (kindsOfDraft.get(d.id) ?? []).includes(k));
    const strata = new Map<string, Draft[]>();
    for (const d of pool) { const s = `${d.vault}|${isoWeek(d.at)}`; (strata.get(s) ?? strata.set(s, []).get(s)!).push(d); }
    const queues = [...strata.keys()].sort().map((s) => seededShuffle(strata.get(s)!.sort((a, b) => (a.id < b.id ? -1 : 1)), `${seed}:${k}:${s}`));
    const rr = seededShuffle(queues.map((_, i) => i), `${seed}:${k}:order`);
    while ((count.get(k) ?? 0) < perKind && queues.some((q) => q.length)) {
      for (const i of rr) {
        if ((count.get(k) ?? 0) >= perKind) break;
        const d = queues[i]!.shift();
        if (!d || chosen.has(d.id)) continue;
        chosen.add(d.id);
        bump(d.id);
      }
    }
  }
  return drafts.filter((d) => chosen.has(d.id)).map((d) => d.id);
}

// ─── a case ─────────────────────────────────────────────────────────────────

export interface Grades {
  /** `${draftId}:${vault}::${rel}` -> grade (the labeller pair's lower grade). */
  labels: ReadonlyMap<string, 0 | 1 | 2>;
  /** draftId -> the correction pass's files and skills. */
  corrections: ReadonlyMap<string, { files: Array<{ rel: string; vault: string }>; skills: Array<{ name: string }> }>;
}

export type StateOf = (vault: string, at: string, rels: readonly string[]) => ReadonlyMap<string, FileState | null>;

const SOURCE_RANK: Record<Source, number> = { incident: 3, legacy: 2, trace: 1 };

/**
 * The case of a selected draft, or null when it carries no expectation once ungraded candidates and
 * files absent at the turn are dropped.
 */
export function caseOf(d: Draft, half: 'train' | 'held', g: Grades, stateOf: StateOf, vaults: readonly string[]): Case | null {
  type F = Omit<ExpectFile, 'state'> & { state: FileState | null };
  const files = new Map<string, F>();
  const put = (f: F): void => {
    const k = `${f.vault}::${f.rel}`;
    const prev = files.get(k);
    if (!prev || f.grade > prev.grade || (f.grade === prev.grade && SOURCE_RANK[f.source] > SOURCE_RANK[prev.source])) files.set(k, prev ? { ...f, deliveredLive: f.deliveredLive ?? prev.deliveredLive } : f);
  };
  for (const f of d.files) put({ rel: f.rel, vault: f.vault, grade: f.grade, source: f.source ?? 'legacy', state: f.state, deliveredLive: null });
  const corr = g.corrections.get(d.id);
  for (const f of corr?.files ?? []) put({ rel: f.rel, vault: f.vault, grade: 2, source: 'incident', state: null, deliveredLive: null });
  for (const c of d.candidates) {
    const grade = g.labels.get(`${d.id}:${c.vault}::${c.rel}`);
    if (grade === undefined) continue;
    put({ rel: c.rel, vault: c.vault, grade, source: 'trace', state: null, deliveredLive: c.deliveredLive });
  }
  // D5 label at the turn for every file not labelled already; a file absent then is unreachable: dropped.
  const need = new Map<string, string[]>();
  for (const f of files.values()) if (f.state === null) (need.get(f.vault) ?? need.set(f.vault, []).get(f.vault)!).push(f.rel);
  for (const [vault, rels] of need) {
    const st = stateOf(vault, d.at, rels);
    for (const rel of rels) {
      const s = st.get(rel) ?? null;
      const k = `${vault}::${rel}`;
      if (s === null) files.delete(k); else files.get(k)!.state = s;
    }
  }
  const expectFiles = [...files.values()].map((f) => ({ ...f, state: f.state! })).sort((a, b) => (`${a.vault}::${a.rel}` < `${b.vault}::${b.rel}` ? -1 : 1));
  const skills = [...d.skills];
  for (const s of corr?.skills ?? []) if (!skills.some((x) => x.name === s.name)) skills.push({ name: s.name, source: 'incident' });
  const sk = skeleton(d, expectFiles, skills, d.rules);
  sk.half = half;
  surfaceProfile(sk.env); // a profile replay.ts cannot start is refused here, at freeze (throws UnknownProfile)
  const kinds = kindsOf(sk, ctxOf(d, vaults));
  sk.expect.never.peerFiles = !kinds.includes('peer');
  sk.headline = !expectFiles.some((f) => f.grade === 2 && f.state === 'later-state');
  const e = sk.expect;
  const any = e.files.length > 0 || e.skills.length > 0 || e.rules.length > 0 || e.silence || e.never.modelCall;
  if (!any) return null;
  return sealCase({ ...sk, kinds });
}

// ─── coverage ───────────────────────────────────────────────────────────────

export interface CoverageRow { kind: KindName; vault: string; source: Source; half: 'train' | 'held'; cases: number }
export interface KindSummary { cases: number; train: number; held: number; bySource: Record<Source, number>; mustCases: number; ciHalfWidth: number | null; lowSample: boolean }

/** Per kind x vault x source x half: how many cases (a case counts under every source it carries). */
export function coverage(cases: readonly Case[]): { rows: CoverageRow[]; perKind: Record<string, KindSummary> } {
  const m = new Map<string, CoverageRow>();
  const perKind: Record<string, KindSummary> = {};
  for (const k of KIND_NAMES) perKind[k] = { cases: 0, train: 0, held: 0, bySource: { incident: 0, trace: 0, legacy: 0 }, mustCases: 0, ciHalfWidth: null, lowSample: true };
  for (const c of cases) {
    const srcs = new Set<Source>(c.evidence.map((e) => e.source));
    const must = c.expect.files.some((f) => f.grade === 2 && f.vault === c.vault);
    for (const k of c.kinds) {
      const s = perKind[k]!;
      s.cases++; s[c.half]++;
      if (must) s.mustCases++;
      for (const src of srcs) {
        s.bySource[src]++;
        const key = `${k}|${c.vault}|${src}|${c.half}`;
        const r = m.get(key) ?? { kind: k, vault: c.vault, source: src, half: c.half, cases: 0 };
        r.cases++;
        m.set(key, r);
      }
    }
  }
  for (const s of Object.values(perKind)) {
    s.ciHalfWidth = s.mustCases > 0 ? 1.96 * Math.sqrt(0.25 / s.mustCases) : null;
    s.lowSample = s.cases < 20;
  }
  const rows = [...m.values()].sort((a, b) => (a.kind === b.kind ? (a.vault === b.vault ? (a.source === b.source ? (a.half < b.half ? -1 : 1) : a.source < b.source ? -1 : 1) : a.vault < b.vault ? -1 : 1) : KIND_NAMES.indexOf(a.kind) - KIND_NAMES.indexOf(b.kind)));
  return { rows, perKind };
}

const KNOWN_GAPS: Partial<Record<KindName, string>> = {
  dispatch: 'not measured: the bench has no dispatch replay (a dispatch prompt reaches the agent through the Agent tool, not the prompt hook); no dispatch turn is mined and the legacy dispatch cases are skipped',
  member: 'a member chat carries no reliable marker in the transcript: such turns are filed as owner',
  codex: 'no preserved Codex rollout of a registered vault carried evidence',
  'agent-search': 'no session ran its own `dreamcontext memory recall` and then opened a file',
};

/** Every kind of the brief with no case, and why. */
export function emptyKinds(perKind: Record<string, KindSummary>, draftKinds: ReadonlyMap<KindName, number>): Array<{ kind: KindName; reason: string }> {
  return KIND_NAMES.filter((k) => perKind[k]!.cases === 0).map((k) => {
    const before = draftKinds.get(k) ?? 0;
    return { kind: k, reason: KNOWN_GAPS[k] ?? (before > 0 ? `${before} mined turns carried it, none kept an expectation once graded` : 'no preserved turn carries it') };
  });
}

// ─── set.json ───────────────────────────────────────────────────────────────

export interface FrozenSet {
  version: 1;
  createdAt: string;
  seed: string;
  inputs: Record<string, string>;
  cases: Record<string, string>;
  coverage: CoverageRow[];
  perKind: Record<string, KindSummary>;
  emptyKinds: Array<{ kind: KindName; reason: string }>;
  headline: { headline: number; reportedOnly: number };
  halves: { train: number; held: number };
  labeller: { model: string | null; kappa: number | null; n: number } | null;
  traceLabels: number;
  notes: string[];
  dropped: number;
  sha: string;
}

export function setSha(s: Omit<FrozenSet, 'sha' | 'createdAt'>): string { return sha256(stableJson(s)); }

export function buildSet(o: { cases: readonly Case[]; inputs: Record<string, string>; seed: string; draftKinds: ReadonlyMap<KindName, number>; labeller: FrozenSet['labeller']; traceLabels: number; dropped: number; notes?: string[]; now?: () => string }): FrozenSet {
  const cov = coverage(o.cases);
  const notes = [...(o.notes ?? [])];
  if (!o.labeller?.model) notes.push('No labeller reached kappa 0.6 against the legacy gold: no trace label was written; the exam runs on incident and legacy cases (and the mechanical skill, silence and machine traces).');
  const body: Omit<FrozenSet, 'sha' | 'createdAt'> = {
    version: 1, seed: o.seed, inputs: o.inputs,
    cases: Object.fromEntries([...o.cases].sort((a, b) => (a.id < b.id ? -1 : 1)).map((c) => [c.id, c.sha])),
    coverage: cov.rows, perKind: cov.perKind, emptyKinds: emptyKinds(cov.perKind, o.draftKinds),
    headline: { headline: o.cases.filter((c) => c.headline).length, reportedOnly: o.cases.filter((c) => !c.headline).length },
    halves: { train: o.cases.filter((c) => c.half === 'train').length, held: o.cases.filter((c) => c.half === 'held').length },
    labeller: o.labeller, traceLabels: o.traceLabels, notes, dropped: o.dropped,
  };
  return { ...body, createdAt: (o.now ?? (() => new Date().toISOString()))(), sha: setSha(body) };
}

export function printSet(s: FrozenSet, log: (l: string) => void = console.log): void {
  log(`set ${s.sha.slice(0, 12)}: ${s.halves.train + s.halves.held} cases (train ${s.halves.train}, held ${s.halves.held}); headline ${s.headline.headline}, reported only ${s.headline.reportedOnly}; dropped ${s.dropped} drafts with no expectation left`);
  log(`labeller: ${s.labeller ? `${s.labeller.model ?? 'none'} (kappa ${s.labeller.kappa === null ? 'n/a' : s.labeller.kappa.toFixed(3)}, ${s.labeller.n} items)` : 'not validated'}; trace labels ${s.traceLabels}`);
  log('kind              cases  train  held  incident  trace  legacy  must  ±CI');
  for (const k of KIND_NAMES) {
    const p = s.perKind[k]!;
    if (!p.cases) continue;
    log(`${k.padEnd(16)} ${String(p.cases).padStart(6)} ${String(p.train).padStart(6)} ${String(p.held).padStart(5)} ${String(p.bySource.incident).padStart(9)} ${String(p.bySource.trace).padStart(6)} ${String(p.bySource.legacy).padStart(7)} ${String(p.mustCases).padStart(5)}  ${p.ciHalfWidth === null ? '  -' : `${(100 * p.ciHalfWidth).toFixed(0)}pt`}${p.lowSample ? '  (low sample)' : ''}`);
  }
  log('per kind x vault x source x half:');
  for (const r of s.coverage) log(`  ${r.kind} / ${r.vault} / ${r.source} / ${r.half}: ${r.cases}`);
  for (const e of s.emptyKinds) log(`  no case: ${e.kind} — ${e.reason}`);
  for (const n of s.notes) log(`  note: ${n}`);
}

// ─── CLI ────────────────────────────────────────────────────────────────────

function allVaults(store: string): string[] {
  return Object.keys(readS2(store)?.vaults ?? {}).sort();
}

function draftKindsMap(drafts: readonly Draft[], vaults: readonly string[]): Map<string, KindName[]> {
  return new Map(drafts.map((d) => [d.id, provisionalKinds(d, vaults)]));
}

function main(): void {
  const a = new Args();
  const store = storePaths().root;
  const seed = a.str('seed', 'bench-202611');
  const drafts = readDrafts(store);
  if (!drafts.length) throw new Error(`no drafts in ${draftsPath(store)}: run mine.ts first.`);
  const vaults = allVaults(store);
  const dk = draftKindsMap(drafts, vaults);

  if (a.has('select')) {
    const force = new Set(a.str('train-sessions').split(',').filter(Boolean));
    const { halves, conflicts } = splitSessions(drafts, dk, seed, force);
    const perKind = a.num('per-kind', PER_KIND_DEFAULT);
    const ids = selectDrafts(drafts, dk, perKind, seed);
    const sel: Selected = { version: 1, at: new Date().toISOString(), seed, perKind, halves, ids, conflicts };
    write0600(selectedPath(store), JSON.stringify(sel));
    const sessions = Object.values(halves);
    console.log(`selected ${ids.length} of ${drafts.length} drafts; sessions train ${sessions.filter((h) => h === 'train').length}, held ${sessions.filter((h) => h === 'held').length}; ${((chosen) => drafts.reduce((n, d) => n + (chosen.has(d.id) ? d.candidates.length : 0), 0))(new Set(ids))} candidates to label`);
    for (const c of conflicts) console.log(`  ${c}`);
    return;
  }

  if (a.has('write')) {
    const sel = JSON.parse(readFileSync(selectedPath(store), 'utf-8')) as Selected;
    const want = new Set(sel.ids);
    const labelRows = readJsonl<{ draftId: string; vault: string; rel: string; grade: 0 | 1 | 2 }>(labelsFile(store));
    const labeller = existsSync(labellerFile(store)) ? JSON.parse(readFileSync(labellerFile(store), 'utf-8')) as { model: string | null; kappa: number | null; n: number } : null;
    // No trace label counts unless the labeller that wrote it was validated (D4).
    const labelsOk = labeller?.model != null && (labeller.kappa ?? 0) >= 0.6;
    const labels = new Map<string, 0 | 1 | 2>(labelsOk ? labelRows.map((r) => [`${r.draftId}:${r.vault}::${r.rel}`, r.grade]) : []);
    const corrections = new Map(readJsonl<{ draftId: string; files: Array<{ rel: string; vault: string }>; skills: Array<{ name: string }> }>(correctionsFile(store)).map((r) => [r.draftId, r]));
    // A file of a vault with no snapshot after the turn is unreachable: dropped, counted per vault, said in the notes.
    const noSnapshot = new Map<string, number>();
    const stateOf: StateOf = (vault, at, rels) => {
      if (!hasSnapshotAfter(vault, at, { store })) noSnapshot.set(vault, (noSnapshot.get(vault) ?? 0) + rels.length);
      return turnStates(vault, at, rels, { store });
    };
    const cases: Case[] = [];
    let dropped = 0;
    for (const d of drafts) {
      if (!want.has(d.id)) continue;
      const half = sel.halves[d.session] ?? 'train';
      const c = caseOf(d, half, { labels, corrections }, stateOf, vaults);
      if (c) cases.push(c); else dropped++;
    }
    writeCases(store, cases);
    const inputs: Record<string, string> = {};
    for (const p of [join(store, 'transcripts', 'manifest.json'), draftsPath(store), selectedPath(store), labelsFile(store), correctionsFile(store), labellerFile(store), s2ManifestPath(store), join(store, 'places.json'), join(store, 'legacy-aliases.json')]) if (existsSync(p)) inputs[p] = sha256File(p);
    for (const v of Object.values(readS2(store)?.vaults ?? {})) inputs[`S2:${v.vault}`] = v.fingerprint;
    const draftKinds = new Map<KindName, number>();
    for (const ks of dk.values()) for (const k of ks) draftKinds.set(k, (draftKinds.get(k) ?? 0) + 1);
    const set = buildSet({ cases, inputs, seed, draftKinds, labeller: labeller ? { model: labeller.model, kappa: labeller.kappa, n: labeller.n } : null, traceLabels: labels.size, dropped, notes: [...sel.conflicts, ...[...noSnapshot].map(([v, n]) => `${n} expected files of vault ${v} dropped: no snapshot of it after their turn (unreachable)`)] });
    write0600(setPath(store), JSON.stringify(set, null, 2));
    printSet(set);
    console.log(`wrote ${setPath(store)} and ${cases.length} cases`);
    return;
  }
  console.log('usage: freeze.ts --select [--seed S] [--per-kind N] [--train-sessions a,b] | --write');
}

if (isMain(import.meta.url)) { try { main(); } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); } }
