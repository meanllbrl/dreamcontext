// The miner (plan hafiza-en-iyi D3, C3): every owner turn of the PRESERVED transcripts (preserve.ts
// output under <store>/transcripts, never ~/.claude directly) that carries evidence becomes a draft.
//
//   vite-node --script scripts/memory-eval/bench/mine.ts [--doc-agenda <session> --doc-agenda-file <rel>]
//       [--doc-number <session> --doc-number-skill <name>] [--legacy-vault <vault>=<legacy name>,…]
//
// Sources of expectation:
//   trace     the session went on to read a brain file or load a skill before his next turn (mechanical
//             here; the hindsight labeller grades the file candidates later), plus silence (a filler
//             turn that opened no brain file) and machine turns (never a model call)
//   incident  the vaults' owner-corrections ledgers (the agent's turn before his correction; the Opus
//             pass in hindsight.ts turns each into expect entries), the rule events whose op is `same`
//             in ~/.dreamcontext/me/rules.json (the rule was needed on the turn before), and Doc's two
//             cases: an agenda-line video turn and a bare phone-number turn, found by their shape in
//             the session named on the CLI (train by rule)
//   legacy    the dc-202611 gold (184 labelled turns): one stratum, unchanged; sealed -> held
// A turn with no evidence is no draft. Drafts (owner data) are written to <store>/drafts.jsonl only.
// $0: no model call, no network.
//
// Exports (stable): Draft, Candidate, MineContext, mineSession, mineIncidents, legacyDrafts, mineAll,
// draftsPath, readDrafts, surfaceOfSession, draftId.

import { closeSync, existsSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { Args, isMain, mkdir0700, readJsonl, realHome, sha256, write0600 } from '../lib.js';
import { relOfKey, walkFiles } from '../turn-clone.js';
import {
  actionsOf, agentSearches, brainRel, briefOf, liveDelivered, linesOfFile, readsOf, replyOf, sessionStartOf, sessionTurns, skillCalls, skillIncident, slashCommandsIn, windowOf,
  type BrainPlace, type SessionTurn, type TLine,
} from './evidence.js';
import { isCardAnswer, isFiller, isMachineRaw, isPhoneTurn, ownerText } from './kinds.js';
import { storePaths } from './paths.js';
import { cwdOf } from './preserve.js';
import { legacyAliasesPath, placesPath, readS2, registeredVaults, type PlacesFile, type RegisteredVault } from './snapshot.js';
import type { Evidence, FileState, Host, Prior, Source, Surface } from './schema.js';

export interface Candidate {
  rel: string;
  vault: string;
  /** read: the agent read it; recall-open: it read it after its own recall. */
  why: 'read' | 'recall-open';
  deliveredLive: boolean | null;
}

/** A file whose grade is known before labelling: the legacy gold's (with its D5 label), or one Doc named (state computed at freeze). */
export interface LegacyFile { rel: string; vault: string; grade: 0 | 1 | 2; state: FileState | null; source?: Source }

export interface Draft {
  id: string;
  vault: string;
  host: Host;
  surface: Surface;
  at: string;
  session: string;
  turnIndex: number;
  raw: string;
  prior: Prior[];
  env: string;
  images: boolean;
  sessionStartedAt: string | null;
  place: PlacesFile[string];
  /** Trace file candidates, graded later (D4). */
  candidates: Candidate[];
  /** Files with a known grade (legacy gold; incident files arrive from the correction pass). */
  files: LegacyFile[];
  skills: Array<{ name: string; source: Source }>;
  rules: Array<{ id: string; source: Source }>;
  silence: boolean;
  evidence: Evidence[];
  /** The agent's final reply before his next turn (the labeller's hindsight). */
  reply: string;
  /** What the agent did before his next turn, one tool call per line (evidence.actionsOf); '' when unknown. */
  actions: string;
  /** The brief the turn points at ("Read and follow <path>"), read from the live brain; null when none. */
  brief: string | null;
  /** His next turn's words (an incident's correction). */
  next: string | null;
  /** An owner correction to turn into expect entries (hindsight.ts --correct). */
  correction: { quote: string; ref: string } | null;
  /** Pinned half: legacy keeps its own, Doc's cases are train by rule. */
  half: 'train' | 'held' | null;
  /** The mined draft lost to a legacy case on the same turn. */
  legacyId: string | null;
}

// ─── shared by freeze and hindsight ─────────────────────────────────────────

/** A seeded generator (mulberry32 over the seed's sha256): the same seed, the same split and sample. */
export function seededRng(seed: string): () => number {
  let a = parseInt(sha256(seed).slice(0, 8), 16) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle<T>(xs: readonly T[], seed: string): T[] {
  const r = seededRng(seed);
  const out = xs.slice();
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}

/** What `freeze.ts --select` decided: the half of every session and the drafts that enter the set. */
export interface Selected { version: 1; at: string; seed: string; perKind: number; halves: Record<string, 'train' | 'held'>; ids: string[]; conflicts: string[] }
export const selectedPath = (store: string): string => join(store, 'selected.json');

/**
 * The surface profile a turn replays under (surface-env.ts SURFACE_PROFILES, or a surface name its
 * PROFILE_ALIASES map): a Codex turn is `codex`; a Claude turn its surface (owner, machine, member and
 * dispatch are aliases there; super and child are profiles of their own).
 */
export const envOf = (host: Host, surface: Surface): string => (host === 'codex' ? 'codex' : surface);

export const draftsPath = (store: string): string => join(store, 'drafts.jsonl');
export class BadDraft extends Error {}

/**
 * The one guard on a draft's shape where drafts cross a file (DraftWriter writes, readDrafts reads): a
 * draft whose `raw` is not a string never reaches a later step (kinds, freeze, the labeller all read it
 * as the hook's prompt text).
 */
export function assertDraft(d: unknown): Draft {
  const x = d as Partial<Draft> | null;
  const id = x && typeof x.id === 'string' ? x.id : '?';
  if (!x || typeof x !== 'object') throw new BadDraft(`draft ${id}: not an object`);
  if (typeof x.raw !== 'string') throw new BadDraft(`draft ${id}: raw is not a string (${x.raw === null ? 'null' : typeof x.raw})`);
  return x as Draft;
}

export const readDrafts = (store: string): Draft[] => readJsonl<Draft>(draftsPath(store)).map(assertDraft);
export const draftId = (host: Host, session: string, turnIndex: number): string => `${host}-${sha256(session).slice(0, 10)}-${turnIndex}`;

// ─── context ────────────────────────────────────────────────────────────────

export interface MineContext {
  places: BrainPlace[];
  /** Skill names known on this machine (S2 project skills plus every skill a session loaded). */
  skills: string[];
  /** Surface per session, from the owner-words ledger (super, basic -> owner, child). */
  ledgerSurface: Map<string, Surface>;
}

const LEDGER_SURFACE: Record<string, Surface> = { super: 'super', basic: 'owner', child: 'child', member: 'member', owner: 'owner' };

export function ledgerSurfaces(home: string = homedir()): Map<string, Surface> {
  const out = new Map<string, Surface>();
  const dir = join(home, '.dreamcontext', 'owner-words');
  let files: string[] = [];
  try { files = readdirSync(dir).filter((n: string) => n.endsWith('.jsonl')); } catch { return out; }
  for (const f of files) for (const r of readJsonl<{ session?: unknown; surface?: unknown }>(join(dir, f))) {
    if (typeof r.session === 'string' && typeof r.surface === 'string' && LEDGER_SURFACE[r.surface]) out.set(r.session, LEDGER_SURFACE[r.surface]!);
  }
  return out;
}

const CHILD_MARK = /You work in your own git worktree: /;
const SUPER_MARK = /(^|\n)<super-(team|tools|brief)\b|^\[super (event|recap|fresh)\]/;

/** The surface a session ran under: the ledger first, else its first prompt; a member chat with no marker is `owner`. */
export function surfaceOfSession(session: string, turns: readonly SessionTurn[], ledger: ReadonlyMap<string, Surface>): Surface {
  const l = ledger.get(session);
  if (l) return l;
  const first = turns[0]?.raw ?? '';
  if (CHILD_MARK.test(first)) return 'child';
  if (turns.some((t) => SUPER_MARK.test(t.raw))) return 'super';
  return 'owner';
}

// ─── one session ────────────────────────────────────────────────────────────

export interface SessionInput {
  lines: readonly TLine[];
  /** Sub-agent files of the session (their reads and skill calls count for the turn they ran in). */
  subLines?: readonly TLine[];
  session: string;
  host: Host;
  vault: string;
  cwd: string | null;
  place: PlacesFile[string];
}

/** Every draft a session yields (trace, silence, machine); incidents are added by mineIncidents. */
export function mineSession(s: SessionInput, ctx: MineContext): Draft[] {
  const turns = sessionTurns(s.lines);
  const surfaceBase = surfaceOfSession(s.session, turns, ctx.ledgerSurface);
  const startedAt = sessionStartOf(s.lines);
  const out: Draft[] = [];
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]!;
    const next = turns[i + 1] ?? null;
    const w = windowOf(s.lines, t.line + 1, next ? next.line : s.lines.length, s.subLines ? { lines: s.subLines, fromAt: t.at, toAt: next?.at ?? null } : null);
    const machine = isMachineRaw(t.raw);
    const surface: Surface = machine ? 'machine' : surfaceBase;
    const live = liveDelivered(t.hookStdout, s.vault);
    const evidence: Evidence[] = [];
    const cands = new Map<string, Candidate>();
    const add = (path: string, why: Candidate['why']): void => {
      const m = brainRel(path, ctx.places, s.cwd ?? undefined);
      if (!m) return;
      const k = `${m.vault}::${m.rel}`;
      if (cands.has(k)) { if (why === 'recall-open') cands.get(k)!.why = why; return; }
      cands.set(k, { rel: m.rel, vault: m.vault, why, deliveredLive: live === null ? null : live.has(k) });
    };
    for (const r of readsOf(w)) add(r.path, 'read');
    for (const q of agentSearches(w)) {
      for (const r of q.opened) add(r.path, 'recall-open');
      if (q.opened.length) evidence.push({ source: 'trace', kind: 'agent-search', ref: sha256(q.query).slice(0, 12), note: q.query });
    }
    for (const c of cands.values()) evidence.push({ source: 'trace', kind: c.why, ref: `${c.vault}::${c.rel}` });
    const called = skillCalls(w);
    const skills: Draft['skills'] = called.map((name) => ({ name, source: 'trace' as Source }));
    for (const n of called) evidence.push({ source: 'trace', kind: 'skill-call', ref: n });
    const nextOwn = next && !isMachineRaw(next.raw) ? ownerText(next.raw) : null;
    // He typed the skill himself: a `/name` command line before his next prompt, or his next words name it.
    const typed = slashCommandsIn(s.lines, t.line + 1, next ? next.line : s.lines.length).map((n) => skillIncident(`/${n}`, ctx.skills, called)).find((n) => n !== null) ?? null;
    const inc = typed ?? (nextOwn ? skillIncident(nextOwn, ctx.skills, called) : null);
    if (inc && !skills.some((x) => x.name === inc)) { skills.push({ name: inc, source: 'incident' }); evidence.push({ source: 'incident', kind: 'skill-named-next', ref: inc }); }
    const own = machine ? '' : ownerText(t.raw);
    const silence = !machine && !isCardAnswer(t.raw) && isFiller(own) && cands.size === 0;
    if (silence) evidence.push({ source: 'trace', kind: 'filler', ref: 'no-brain-file' });
    if (machine) evidence.push({ source: 'trace', kind: 'machine', ref: 'no-model-call' });
    if (cands.size === 0 && skills.length === 0 && !silence && !machine) continue; // no evidence: no draft
    out.push({
      id: draftId(s.host, s.session, t.index), vault: s.vault, host: s.host, surface, at: t.at, session: s.session, turnIndex: t.index,
      raw: t.raw, prior: t.prior, env: envOf(s.host, surface), images: t.images, sessionStartedAt: startedAt, place: s.place,
      candidates: [...cands.values()], files: [], skills, rules: [], silence, evidence, reply: replyOf(w), actions: actionsOf(w), brief: briefOf(t.raw, ctx.places, s.cwd ?? undefined), next: nextOwn,
      correction: null, half: null, legacyId: null,
    });
  }
  return out;
}

/** A draft for a turn that carried no mechanical evidence (an incident names it). */
export function bareDraft(s: SessionInput, turns: readonly SessionTurn[], i: number, ctx: MineContext): Draft {
  const t = turns[i]!;
  const next = turns[i + 1] ?? null;
  const w = windowOf(s.lines, t.line + 1, next ? next.line : s.lines.length);
  const machine = isMachineRaw(t.raw);
  const surface: Surface = machine ? 'machine' : surfaceOfSession(s.session, turns, ctx.ledgerSurface);
  return {
    id: draftId(s.host, s.session, t.index), vault: s.vault, host: s.host, surface, at: t.at, session: s.session, turnIndex: t.index,
    raw: t.raw, prior: t.prior, env: envOf(s.host, surface), images: t.images, sessionStartedAt: sessionStartOf(s.lines), place: s.place,
    candidates: [], files: [], skills: [], rules: [], silence: false, evidence: [], reply: replyOf(w), actions: actionsOf(w), brief: briefOf(t.raw, ctx.places, s.cwd ?? undefined),
    next: next && !isMachineRaw(next.raw) ? ownerText(next.raw) : null, correction: null, half: null, legacyId: null,
  };
}

// ─── incidents ──────────────────────────────────────────────────────────────

export interface CorrectionItem { id: string; at: string; session: string; quote: string }
export interface SameEvent { ruleId: string; eid: string; at: string; conversation: string }
export interface DocCases { agenda?: { session: string; file: string }; number?: { session: string; skill: string } }

/** The owner turn before the one at `at` (the agent's turn his correction or repeat answers). */
function turnBefore(turns: readonly SessionTurn[], at: string, quote?: string): number | null {
  const ms = Date.parse(at);
  let idx = -1;
  if (quote) {
    const q = quote.trim().slice(0, 60);
    idx = turns.findIndex((t) => q.length >= 8 && t.raw.includes(q));
  }
  if (idx < 0) {
    // The correction turn: the last owner turn at or before the record's time (2 min slack).
    for (let i = 0; i < turns.length; i++) if (Date.parse(turns[i]!.at) <= ms + 120_000) idx = i;
  }
  return idx > 0 ? idx - 1 : null;
}

export interface IncidentReport { corrections: number; placed: number; sameEvents: number; samePlaced: number; doc: string[] }

/**
 * Overlays incident expectations onto the drafts (adds a bare draft when the turn had no trace
 * evidence). `sessions` maps a session id to what mineSession was given.
 */
export function mineIncidents(drafts: Map<string, Draft>, sessions: ReadonlyMap<string, SessionInput>, ctx: MineContext, inc: { corrections: Array<CorrectionItem & { vault: string }>; same: SameEvent[]; doc: DocCases }): IncidentReport {
  const rep: IncidentReport = { corrections: inc.corrections.length, placed: 0, sameEvents: inc.same.length, samePlaced: 0, doc: [] };
  const turnsOf = new Map<string, SessionTurn[]>();
  const turns = (sid: string): SessionTurn[] | null => {
    const s = sessions.get(sid);
    if (!s) return null;
    if (!turnsOf.has(sid)) turnsOf.set(sid, sessionTurns(s.lines));
    return turnsOf.get(sid)!;
  };
  const draftAt = (sid: string, i: number): Draft => {
    const s = sessions.get(sid)!;
    const id = draftId(s.host, sid, turns(sid)![i]!.index);
    if (!drafts.has(id)) drafts.set(id, bareDraft(s, turns(sid)!, i, ctx));
    return drafts.get(id)!;
  };
  for (const c of inc.corrections) {
    const ts = turns(c.session);
    if (!ts) continue;
    const i = turnBefore(ts, c.at, c.quote);
    if (i === null) continue;
    const d = draftAt(c.session, i);
    d.correction = { quote: c.quote, ref: c.id };
    d.evidence.push({ source: 'incident', kind: 'correction', ref: c.id });
    rep.placed++;
  }
  for (const e of inc.same) {
    const ts = turns(e.conversation);
    if (!ts) continue;
    const i = turnBefore(ts, e.at);
    if (i === null) continue;
    const d = draftAt(e.conversation, i);
    if (!d.rules.some((r) => r.id === e.ruleId)) d.rules.push({ id: e.ruleId, source: 'incident' });
    d.evidence.push({ source: 'incident', kind: 'rule-same', ref: e.eid });
    rep.samePlaced++;
  }
  if (inc.doc.agenda) {
    const ts = turns(inc.doc.agenda.session);
    const i = ts ? ts.findIndex((t) => /(^|\n\n)\[About agenda line /.test(t.raw)) : -1;
    if (ts && i >= 0) {
      const d = draftAt(inc.doc.agenda.session, i);
      d.files.push({ rel: inc.doc.agenda.file, vault: d.vault, grade: 2, state: null, source: 'incident' });
      d.evidence.push({ source: 'incident', kind: 'doc-agenda', ref: 'doc-1' });
      d.half = 'train';
      rep.doc.push('agenda placed');
    } else rep.doc.push('agenda NOT placed: no agenda-line turn in that session');
  }
  if (inc.doc.number) {
    const ts = turns(inc.doc.number.session);
    const i = ts ? ts.findIndex((t) => !isMachineRaw(t.raw) && isPhoneTurn(ownerText(t.raw))) : -1;
    if (ts && i >= 0) {
      const d = draftAt(inc.doc.number.session, i);
      if (!d.skills.some((s) => s.name === inc.doc.number!.skill)) d.skills.push({ name: inc.doc.number.skill, source: 'incident' });
      d.evidence.push({ source: 'incident', kind: 'doc-number', ref: 'doc-2' });
      d.half = 'train';
      rep.doc.push('number placed');
    } else rep.doc.push('number NOT placed: no owner turn in that session carries a phone number with at most six other words');
  }
  return rep;
}

/** Every vault's owner-corrections ledger, read from the live brain (read only). */
export function readCorrections(home: string = homedir()): Array<CorrectionItem & { vault: string }> {
  const out: Array<CorrectionItem & { vault: string }> = [];
  for (const v of registeredVaults(home)) {
    let j: { items?: unknown[] } | null = null;
    try { j = JSON.parse(readFileSync(join(v.project, '_dream_context', 'state', '.owner-corrections.json'), 'utf-8')); } catch { continue; }
    for (const it of j?.items ?? []) {
      const o = it as Record<string, unknown>;
      if (typeof o.session === 'string' && typeof o.at === 'string' && typeof o.quote === 'string') out.push({ id: String(o.id ?? sha256(o.quote).slice(0, 10)), at: o.at, session: o.session, quote: o.quote, vault: v.vault });
    }
  }
  return out;
}

/** Rule events whose op is `same` (he said the rule again) in the machine-wide rules file. */
export function readSameEvents(home: string = homedir()): SameEvent[] {
  let j: { rules?: unknown } | null = null;
  try { j = JSON.parse(readFileSync(join(home, '.dreamcontext', 'me', 'rules.json'), 'utf-8')); } catch { return []; }
  const rules = Array.isArray(j?.rules) ? j!.rules as unknown[] : Object.values((j?.rules ?? {}) as Record<string, unknown>);
  const out: SameEvent[] = [];
  for (const r of rules) {
    const rr = r as { id?: unknown; events?: unknown[] };
    for (const e of rr.events ?? []) {
      const ee = e as Record<string, unknown>;
      if (ee.op === 'same' && typeof rr.id === 'string' && rr.id && typeof ee.at === 'string' && typeof ee.conversation === 'string') out.push({ ruleId: rr.id, eid: String(ee.eid ?? ''), at: ee.at, conversation: ee.conversation });
    }
  }
  return out;
}

// ─── legacy gold ────────────────────────────────────────────────────────────

export interface LegacyExtract {
  id: string; half: 'train' | 'sealed'; surface: string; vault: string; at: string; session: string; raw: string;
  prior: Prior[]; must: Record<string, { rel: string | null; label: string }>; nothingFits: boolean; labelled: Record<string, number>;
}

export const legacySetPath = (home: string = realHome()): string => join(home, '.dreamcontext', 'eval-frozen', 'dc-202611', 'fixed', 'set.json');

export interface LegacySet { cases: LegacyExtract[]; dispatchSkipped: number }

/**
 * THE reader of the dc-202611 set (every user under bench/ goes through it). The bench has no dispatch
 * replay (replay runs the prompt hook only), so a dispatch case (its `raw` is the Agent tool's input
 * object, not a prompt) is skipped and counted, reported as not measured. Every case kept has a string
 * raw, a valid time, a session and a train|sealed half (else it throws, naming the case); its prior,
 * must and labelled default to empty.
 */
export function legacyCasesOf(setJson: unknown): LegacySet {
  const cases = (setJson as { cases?: Record<string, { extract?: unknown }> } | null)?.cases ?? {};
  const out: LegacyExtract[] = [];
  let dispatchSkipped = 0;
  for (const [k, v] of Object.entries(cases)) {
    const e = (v?.extract ?? null) as Partial<LegacyExtract> | null;
    const id = typeof e?.id === 'string' ? e.id : k;
    if (!e) throw new BadDraft(`legacy case ${id}: no extract`);
    if (e.surface === 'dispatch') { dispatchSkipped++; continue; }
    if (typeof e.raw !== 'string') throw new BadDraft(`legacy case ${id}: raw is not a string (${e.raw === null ? 'null' : typeof e.raw})`);
    if (typeof e.at !== 'string' || !Number.isFinite(Date.parse(e.at))) throw new BadDraft(`legacy case ${id}: no valid time`);
    if (typeof e.session !== 'string' || !e.session) throw new BadDraft(`legacy case ${id}: no session`);
    if (e.half !== 'train' && e.half !== 'sealed') throw new BadDraft(`legacy case ${id}: half is neither train nor sealed`);
    if (typeof e.vault !== 'string' || !e.vault) throw new BadDraft(`legacy case ${id}: no vault`);
    out.push({
      id, half: e.half, surface: typeof e.surface === 'string' ? e.surface : 'owner', vault: e.vault, at: e.at, session: e.session, raw: e.raw,
      prior: Array.isArray(e.prior) ? e.prior.filter((p) => p && typeof p.text === 'string').map((p) => ({ text: p.text, at: typeof p.at === 'string' ? p.at : '', start: p.start === true })) : [],
      must: e.must && typeof e.must === 'object' ? e.must : {}, nothingFits: e.nothingFits === true,
      labelled: e.labelled && typeof e.labelled === 'object' ? e.labelled : {},
    });
  }
  return { cases: out, dispatchSkipped };
}

/** The dc-202611 set of this home, or null when it is not there. */
export function readLegacySet(home: string = realHome()): LegacySet | null {
  const p = legacySetPath(home);
  if (!existsSync(p)) return null;
  return legacyCasesOf(JSON.parse(readFileSync(p, 'utf-8')));
}

const SURF = new Set(['owner', 'super', 'member', 'child', 'dispatch', 'machine']);

/**
 * The dc-202611 gold as drafts (unchanged: its grades, its must labels). `relOf(vault, key)` resolves a
 * non-must doc key to its file; `vaultOf(legacyName)` maps the epoch's vault name to the registered one.
 */
export function legacyDrafts(cases: readonly LegacyExtract[], relOf: (vault: string, key: string) => string | null, vaultOf: (legacy: string) => string): Draft[] {
  const out: Draft[] = [];
  for (const e of cases) {
    const vault = vaultOf(e.vault);
    const files: LegacyFile[] = [];
    for (const [key, grade] of Object.entries(e.labelled ?? {})) {
      if (grade !== 0 && grade !== 1 && grade !== 2) continue;
      const peer = key.includes('::') ? key.slice(0, key.indexOf('::')) : null;
      const fv = peer ? vaultOf(peer) : vault;
      const m = e.must[key];
      const rel = m?.rel ?? relOf(fv, key.replace(/^[^:]+::/, ''));
      if (!rel || m?.label === 'missing') continue;
      const state: FileState = m && (m.label === 'exact' || m.label === 'edited-after' || m.label === 'commit-version') ? m.label : 'exact';
      files.push({ rel, vault: fv, grade, state, source: 'legacy' });
    }
    const surface = (SURF.has(e.surface) ? e.surface : 'owner') as Surface;
    const legacyEvidence: Evidence[] = [{ source: 'legacy', kind: 'gold', ref: e.id }];
    out.push({
      id: `legacy-${e.id}`, vault, host: 'claude', surface, at: new Date(e.at).toISOString(), session: e.session, turnIndex: e.prior.length,
      raw: e.raw, prior: e.prior, env: envOf('claude', surface), images: false, sessionStartedAt: e.prior[0]?.at ?? null, place: { via: 'vault', repo: null },
      candidates: [], files, skills: [], rules: [], silence: e.nothingFits === true, evidence: legacyEvidence, reply: '', actions: '', brief: null, next: null,
      correction: null, half: e.half === 'sealed' ? 'held' : 'train', legacyId: e.id,
    });
  }
  return out;
}

// ─── the whole run ──────────────────────────────────────────────────────────

interface ManifestEntry { host: Host; vault: string; source: string }

/**
 * drafts.jsonl written one draft at a time (mode 0600, to a temp file renamed at the end), so the
 * store's drafts are never all in memory at once.
 */
export class DraftWriter {
  private fd: number;
  private readonly tmp: string;
  count = 0;
  constructor(readonly path: string) {
    mkdir0700(dirname(path));
    this.tmp = `${path}.${process.pid}.tmp`;
    this.fd = openSync(this.tmp, 'w', 0o600);
  }
  write(d: Draft): void { assertDraft(d); writeSync(this.fd, `${JSON.stringify(d)}\n`); this.count++; }
  close(): void { closeSync(this.fd); renameSync(this.tmp, this.path); }
  abort(): void { try { closeSync(this.fd); } catch { /* closed */ } rmSync(this.tmp, { force: true }); }
}

/** The brain places of the registered vaults, plus the S2 vault folders (a worktree path maps by name). */
export function brainPlaces(home: string = homedir()): BrainPlace[] {
  const out: BrainPlace[] = [];
  for (const v of registeredVaults(home)) {
    const b = join(v.project, '_dream_context');
    let real = b; try { real = realpathSync(b); } catch { /* keep */ }
    out.push({ vault: v.vault, brain: real, aliases: real !== b ? [b] : [] });
  }
  return out;
}

export interface MineReport { sessions: number; drafts: number; bySource: Record<string, number>; byVaultHost: Record<string, number>; legacy: number; legacyOverlaps: number; legacyDispatchSkipped: number; incidents: IncidentReport }

export function mineAll(o: { store: string; home?: string; doc?: DocCases; legacyVault?: Record<string, string>; log?: (s: string) => void }): MineReport {
  const home = o.home ?? homedir();
  const log = o.log ?? console.log;
  const tdir = join(o.store, 'transcripts');
  const manifest = JSON.parse(readFileSync(join(tdir, 'manifest.json'), 'utf-8')) as { files: Record<string, ManifestEntry> };
  const s2 = readS2(o.store);
  const ctxSkills = new Set<string>();
  for (const v of Object.values(s2?.vaults ?? {})) { v.skills.forEach((s) => ctxSkills.add(s)); Object.values(v.repos).forEach((r) => r.forEach((s) => ctxSkills.add(s))); }
  const ctx: MineContext = { places: brainPlaces(home), skills: [], ledgerSurface: ledgerSurfaces(home) };

  // Group preserved files: main transcripts by session id; sub-agent files under `<session>/subagents/`.
  const mains = new Map<string, { path: string; e: ManifestEntry }>();
  const subs = new Map<string, string[]>();
  for (const [rel, e] of Object.entries(manifest.files)) {
    const path = join(tdir, rel);
    const parts = rel.split('/');
    const sa = parts.indexOf('subagents');
    if (e.host === 'claude' && sa > 0) { const sid = parts[sa - 1]!; (subs.get(sid) ?? subs.set(sid, []).get(sid)!).push(path); continue; }
    const sid = e.host === 'codex' ? (/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(rel)?.[1] ?? basename(rel, '.jsonl')) : basename(rel, '.jsonl');
    const prev = mains.get(sid);
    // The same session preserved from two account roots: keep the larger copy.
    if (!prev || (existsSync(path) && statSync(path).size > statSync(prev.path).size)) mains.set(sid, { path, e });
  }

  // Memory is bounded by ONE session, never the store (6,946 transcripts, 14 GB raw, single files over
  // 200 MB): each pass parses one session and its sub-agent files, slimmed (evidence.linesOfFile), and
  // drops them before the next. Pass 1 only collects the skills sessions loaded (skillIncident needs the
  // whole list before any turn is mined). Pass 2 mines each session; it keeps the parsed session only for
  // the few sessions an incident names (corrections, repeated rules, Doc's two), for mineIncidents.
  const vaultsReg = registeredVaults(home);
  const load = (sid: string): SessionInput => {
    const { path, e } = mains.get(sid)!;
    const lines = linesOfFile(path, e.host);
    const subLines = (subs.get(sid) ?? []).flatMap((p) => { try { return linesOfFile(p, 'claude'); } catch { return []; } });
    const cwd = (lines.find((l) => typeof l.cwd === 'string')?.cwd as string | undefined) ?? cwdOf(path);
    return { lines, subLines, session: sid, host: e.host, vault: e.vault, cwd, place: placeOf(cwd, e.vault, home, vaultsReg) };
  };
  const order = [...mains.keys()].sort();
  for (const sid of order) {
    const s = load(sid);
    for (const n of skillCalls(windowOf(s.lines, 0, s.lines.length, { lines: s.subLines ?? [], fromAt: '1970-01-01T00:00:00.000Z', toAt: null }))) ctxSkills.add(n);
  }
  ctx.skills = [...ctxSkills].sort();

  const corrections = readCorrections(home);
  const same = readSameEvents(home);
  const doc = o.doc ?? {};
  const named = new Set<string>([...corrections.map((c) => c.session), ...same.map((e) => e.conversation), ...(doc.agenda ? [doc.agenda.session] : []), ...(doc.number ? [doc.number.session] : [])]);

  // Legacy first (it needs no transcript): the dc-202611 set, unchanged. A mined draft of the same turn
  // yields to it (its incident evidence moves over), so those sessions' drafts stay in memory for the fold.
  const legacySet = readLegacySet();
  let legacy: Draft[] = [];
  const legacyReport = { dispatchSkipped: legacySet?.dispatchSkipped ?? 0 };
  if (legacySet) {
    const alias = o.legacyVault ?? {};
    const back = Object.fromEntries(Object.entries(alias).map(([k, v]) => [v, k]));
    const relCache = new Map<string, Set<string>>();
    const relsOf = (vault: string): Set<string> => {
      if (!relCache.has(vault)) {
        const e = s2?.vaults[vault];
        const set = new Set<string>();
        if (e) { walkFiles(join(e.dir, '_dream_context')).forEach((r: string) => set.add(r)); }
        relCache.set(vault, set);
      }
      return relCache.get(vault)!;
    };
    legacy = legacyDrafts(legacySet.cases, (v, key) => relOfKey(key, relsOf(v)), (l) => back[l] ?? l);
  }
  const turnKey = (d: Draft): string => `${d.session}@${Math.round(Date.parse(d.at) / 2000)}`;
  const legacyKeys = new Set(legacy.map(turnKey));
  const legacySessions = new Set(legacy.map((l) => l.session));

  // Pass 2: drafts of a session no incident and no legacy case touches go straight to disk.
  const out = new DraftWriter(draftsPath(o.store));
  const places: PlacesFile = {};
  const bySource: Record<string, number> = {};
  const byVaultHost: Record<string, number> = {};
  const emit = (d: Draft): void => {
    out.write(d);
    places[d.id] = d.place;
    for (const src of new Set(d.evidence.map((e) => e.source))) bySource[src] = (bySource[src] ?? 0) + 1;
    byVaultHost[`${d.vault} / ${d.host}`] = (byVaultHost[`${d.vault} / ${d.host}`] ?? 0) + 1;
  };
  const sessions = new Map<string, SessionInput>();
  const kept = new Map<string, Draft>();
  let incidents: IncidentReport = { corrections: 0, placed: 0, sameEvents: 0, samePlaced: 0, doc: [] };
  let legacyOverlaps = 0;
  try {
    for (const sid of order) {
      const s = load(sid);
      const ds = mineSession(s, ctx);
      if (named.has(sid) || legacySessions.has(sid)) for (const d of ds) kept.set(d.id, d);
      else for (const d of ds) emit(d);
      if (named.has(sid)) sessions.set(sid, s);
    }
    incidents = mineIncidents(kept, sessions, ctx, { corrections, same, doc });
    sessions.clear();
    const byTurn = new Map<string, Draft>();
    for (const d of kept.values()) if (legacyKeys.has(turnKey(d))) byTurn.set(turnKey(d), d);
    for (const l of legacy) {
      const hit = byTurn.get(turnKey(l));
      if (!hit) continue;
      legacyOverlaps++;
      l.rules.push(...hit.rules);
      l.skills.push(...hit.skills.filter((s) => s.source === 'incident' && !l.skills.some((x) => x.name === s.name)));
      l.evidence.push(...hit.evidence.filter((e) => e.source === 'incident'));
      if (hit.correction) l.correction = hit.correction;
      l.files.push(...hit.files.filter((f) => !l.files.some((x) => x.vault === f.vault && x.rel === f.rel)));
      l.reply = hit.reply; l.actions = hit.actions; l.brief = hit.brief; l.next = hit.next; l.place = hit.place; l.sessionStartedAt = hit.sessionStartedAt;
      kept.delete(hit.id);
    }
    for (const d of kept.values()) emit(d);
    for (const l of legacy) emit(l);
    out.close();
  } catch (e) { out.abort(); throw e; }
  write0600(placesPath(o.store), JSON.stringify(places));
  write0600(legacyAliasesPath(o.store), JSON.stringify(o.legacyVault ?? {}));

  const rep: MineReport = { sessions: mains.size, drafts: out.count, bySource, byVaultHost, legacy: legacy.length, legacyOverlaps, legacyDispatchSkipped: legacyReport.dispatchSkipped, incidents };
  log(`mine: ${rep.sessions} sessions, ${rep.drafts} drafts (${rep.legacy} legacy, ${rep.legacyOverlaps} mined turns folded into them)`);
  log(`  legacy dispatch cases skipped: ${rep.legacyDispatchSkipped} (no dispatch replay; reported as not measured)`);
  for (const [k, n] of Object.entries(bySource).sort()) log(`  source ${k}: ${n}`);
  for (const [k, n] of Object.entries(byVaultHost).sort()) log(`  ${k}: ${n}`);
  log(`  corrections placed ${incidents.placed}/${incidents.corrections}, rule repeats placed ${incidents.samePlaced}/${incidents.sameEvents}${incidents.doc.length ? `, Doc: ${incidents.doc.join('; ')}` : ''}`);
  return rep;
}

/** Whether a session ran in the vault itself or a linked repo (by folder name), for the clone's stand-in repo. */
export function placeOf(cwd: string | null, vault: string, home: string = homedir(), registered?: readonly RegisteredVault[]): PlacesFile[string] {
  if (!cwd) return { via: 'vault', repo: null };
  const rv = (registered ?? registeredVaults(home)).find((v) => v.vault === vault);
  if (!rv) return { via: 'vault', repo: null };
  const inside = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
  if (inside(cwd, rv.project)) return { via: 'vault', repo: null };
  for (const lr of rv.linked) if (inside(cwd, lr)) return { via: 'linked-repo', repo: lr.split(sep).filter(Boolean).pop() ?? null };
  const wt = join(home, '.claude-worktrees');
  if (inside(cwd, wt)) {
    const first = cwd.slice(wt.length + 1).split(sep)[0] ?? '';
    for (const lr of rv.linked) { const n = lr.split(sep).filter(Boolean).pop() ?? ''; if (n && (first === n || first.startsWith(`${n}-`))) return { via: 'worktree-name', repo: n }; }
  }
  return { via: 'vault', repo: null };
}

if (isMain(import.meta.url)) {
  try {
    const a = new Args();
    const doc: DocCases = {};
    if (a.has('doc-agenda')) {
      if (!a.str('doc-agenda-file')) throw new Error('--doc-agenda needs --doc-agenda-file <rel> (the task file he expected)');
      doc.agenda = { session: a.str('doc-agenda'), file: a.str('doc-agenda-file') };
    }
    if (a.has('doc-number')) {
      if (!a.str('doc-number-skill')) throw new Error('--doc-number needs --doc-number-skill <name> (the skill he expected)');
      doc.number = { session: a.str('doc-number'), skill: a.str('doc-number-skill') };
    }
    const legacyVault = Object.fromEntries(a.str('legacy-vault').split(',').filter(Boolean).map((kv) => kv.split('=') as [string, string]));
    mineAll({ store: storePaths().root, doc, legacyVault });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
