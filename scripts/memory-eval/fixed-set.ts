// C2 Fixed set: everything a run compares on, copied once and hashed.
//
//   npx tsx scripts/memory-eval/fixed-set.ts [--write] [--verify]
//
// 1. Copies every session transcript the cases name into fixed/transcripts/ (they expire 30 days
//    after 4 Nov) and checks S1 (the text snapshot of both live brains, made once).
// 2. Extracts per case: the session's prior user prompts (raw, in order, with the SessionStart
//    boundaries between them), `history` (owner turns and the agent's final replies before the
//    turn, no tool output, the most recent up to 24 KB), the turn-time label of every must file.
// 3. Checks each behaviour must scenario's fact against the turn-time must file: every span it
//    quotes must occur verbatim there; a fact that fails is listed for facts.ts.
// 4. Writes set.json with a sha256 for every input and extract. A run whose hashes differ refuses
//    to compare with the baseline (verifySet).
// $0: no model call.

import { copyFileSync, existsSync, readFileSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import {
  Args, epochDir, fixedDir, goldDir, isMain, legacyVaults, mkdir0700, readJsonl, s0Dir, s1Dir, setJsonPath, sha256, sha256File,
  stableJson, transcriptsDir, write0600,
} from './lib.js';
import { defaultSources, turnClone, type MustLabel } from './turn-clone.js';

export const HISTORY_MAX_BYTES = 24 * 1024;

export interface GoldRow {
  id: string; half: 'train' | 'sealed'; surface: string; vault: string; at: string; text: string;
  session: string; record_uuid: string; labels: Record<string, number>; nothing_fits?: boolean;
  prev_owner_text?: string;
}

export interface HistoryTurn { role: 'owner' | 'agent'; text: string; at: string }

export interface CaseExtract {
  id: string; half: 'train' | 'sealed'; surface: string; vault: string; at: string; session: string;
  /** The turn as the hook received it (`turns.jsonl` raw). */
  raw: string;
  /** Earlier prompts of the same session, raw, in order. `start` = a SessionStart ran before it (start, clear, compact). */
  prior: Array<{ text: string; at: string; start: boolean }>;
  /** A SessionStart ran between the last prior prompt and the turn. */
  startBeforeTurn: boolean;
  history: HistoryTurn[];
  queued: number;
  must: Record<string, { rel: string | null; label: MustLabel }>;
  label: MustLabel | null;
  nothingFits: boolean;
  labelled: Record<string, number>;
}

export interface FixedSet {
  version: 1;
  createdAt: string;
  inputs: Record<string, string>;
  cases: Record<string, { extract: CaseExtract; sha: string }>;
  scenarios: ScenarioCheck[];
  sha: string;
}

export interface ScenarioCheck { id: string; kind: string; caseId: string; mustKey?: string; fact?: string; spans: string[]; missingSpans: string[]; mustRel: string | null; status: 'kept' | 'rewrite' | 'no-must-file' | 'n/a' }

// ─── transcripts ────────────────────────────────────────────────────────────

export function transcriptRoots(home = homedir()): string[] {
  return [join(home, '.claude', 'projects'), join(home, '.dreamcontext', 'claude-accounts')].filter((p) => existsSync(p));
}

/** Copy each named session's transcript (the largest copy found) unless already copied. */
export function copyTranscripts(sessions: Iterable<string>, out = transcriptsDir()): { copied: number; kept: number; missing: string[] } {
  mkdir0700(out);
  const want = new Set([...sessions].filter((s) => !existsSync(join(out, `${s}.jsonl`))));
  const res = { copied: 0, kept: 0, missing: [] as string[] };
  for (const s of sessions) if (!want.has(s)) res.kept++;
  if (want.size === 0) return res;
  const found = new Map<string, string>();
  for (const r of transcriptRoots()) {
    const list = execFileSync('find', [r, '-name', '*.jsonl', '-type', 'f'], { maxBuffer: 1 << 28 }).toString().split('\n');
    for (const p of list) {
      const id = basename(p, '.jsonl');
      if (!want.has(id)) continue;
      const prev = found.get(id);
      if (!prev || statSync(p).size > statSync(prev).size) found.set(id, p);
    }
  }
  for (const s of want) {
    const src = found.get(s);
    if (!src) { res.missing.push(s); continue; }
    const dst = join(out, `${s}.jsonl`);
    copyFileSync(src, dst);
    const st = statSync(src);
    utimesSync(dst, st.atime, st.mtime);
    res.copied++;
  }
  return res;
}

// ─── S1 ─────────────────────────────────────────────────────────────────────

/** Folders the 13 Nov copy (S0) holds; S1 keeps the same set (the corpus reads nothing else). */
export const S1_DROP_DIRS = ['council', 'inbox', 'marketing', 'tmp', 'workspace'];
const S1_EXCLUDES = ['*.png', '*.jpg', '*.jpeg', '*.gif', '*.webp', '*.mp4', '*.mov', '*.mp3', '*.wav', '*.m4a', '*.pdf', '*.zip', '*.onnx', '*.bin', '*.heic', '*.ico', '*.woff*', '*.ttf', '.git', '.secrets.json', '.brain-local.json', '.agent-sessions*'];

/**
 * S1, made once (15 Nov 00:33 UTC for this epoch): each live brain's `_dream_context/` only (never the
 * project root: a project root can hold `.env*`), text only, mtimes kept (`rsync -a`), the S0 folder set,
 * and births by the S0 freeze's rule (a frontmatter created date first, else the file's birth time).
 */
export function makeS1(sources: Record<string, string>, out: string): void {
  if (existsSync(out)) throw new Error(`S1 already exists at ${out}: it is made once.`);
  mkdir0700(out);
  write0600(join(out, 'T1.txt'), `${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}\n`);
  for (const [v, src] of Object.entries(sources)) {
    const dst = join(out, v, '_dream_context');
    mkdir0700(dst);
    execFileSync('rsync', ['-a', ...S1_EXCLUDES.map((e) => `--exclude=${e}`), `${src}/`, `${dst}/`]);
    for (const d of S1_DROP_DIRS) execFileSync('rm', ['-rf', join(dst, d)]);
    const births: Record<string, string> = {};
    const walk = (dir: string): void => {
      for (const n of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, n.name);
        if (n.isDirectory()) { walk(abs); continue; }
        if (!n.isFile()) continue;
        const rel = abs.slice(dst.length + 1);
        if (rel.endsWith('.md')) {
          const m = /^created(?:_at)?:\s*['"]?(\d{4}-\d{2}-\d{2})/m.exec(readFileSync(abs, 'utf-8').slice(0, 4000));
          if (m) { births[rel] = new Date(Date.parse(`${m[1]}T00:00:00+03:00`)).toISOString(); continue; }
        }
        try { births[rel] = new Date(statSync(join(src, rel)).birthtimeMs).toISOString(); } catch { /* gone */ }
      }
    };
    walk(dst);
    write0600(join(out, v, 'births.json'), JSON.stringify(births));
  }
}

// ─── transcript extraction ──────────────────────────────────────────────────

interface TLine { type?: string; subtype?: string; uuid?: string; isMeta?: boolean; isSidechain?: boolean; timestamp?: string; message?: { role?: string; content?: unknown }; attachment?: { hookEvent?: string; hookName?: string } }

function textOf(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  if (content.some((b) => b && typeof b === 'object' && (b as { type?: string }).type === 'tool_result')) return null;
  const parts = content.filter((b) => b && (b as { type?: string }).type === 'text').map((b) => String((b as { text?: unknown }).text ?? ''));
  return parts.length ? parts.join('\n') : null;
}

const MACHINE_PREFIX = /^\s*(<local-command-|<command-name>|<command-message>|Caveat: The messages below)/;

/** A user line that reached the prompt hook as a prompt (not a tool result, not a meta or local-command echo). */
export function isPromptLine(l: TLine): string | null {
  if (l.type !== 'user' || l.isMeta || l.isSidechain || !l.message) return null;
  const t = textOf(l.message.content);
  if (t === null || !t.trim() || MACHINE_PREFIX.test(t)) return null;
  return t;
}

export function readTranscript(path: string): TLine[] {
  const out: TLine[] = [];
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as TLine); } catch { /* torn */ }
  }
  return out;
}

/** Prior prompts, SessionStart boundaries, and the conversation before the case's record. */
export function extractSession(lines: readonly TLine[], recordUuid: string, at: string): Pick<CaseExtract, 'prior' | 'startBeforeTurn' | 'history' | 'queued'> {
  const prior: CaseExtract['prior'] = [];
  const history: HistoryTurn[] = [];
  let start = true; // the session's own start
  let queued = 0;
  let lastAgent: string | null = null; let lastAgentAt = '';
  const flushAgent = (): void => { if (lastAgent) history.push({ role: 'agent', text: lastAgent, at: lastAgentAt }); lastAgent = null; };
  for (const l of lines) {
    if (l.uuid === recordUuid) break;
    if (l.timestamp && Date.parse(l.timestamp) >= Date.parse(at)) break;
    // A message the owner typed while the agent worked (not a task notification): it reaches the hook later, in another form.
    if (l.type === 'queue-operation' && (l as { operation?: string }).operation === 'enqueue' && typeof (l as { content?: unknown }).content === 'string' && !String((l as { content?: unknown }).content).startsWith('<task-notification')) queued++;
    if ((l.type === 'system' && l.subtype === 'compact_boundary') || (l.type === 'attachment' && l.attachment?.hookEvent === 'SessionStart' && /:(compact|clear)$/.test(l.attachment.hookName ?? ''))) {
      start = true;
      continue;
    }
    if (l.type === 'assistant' && l.message && Array.isArray(l.message.content)) {
      const t = (l.message.content as Array<{ type?: string; text?: string }>).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n').trim();
      if (t) { lastAgent = t; lastAgentAt = l.timestamp ?? ''; }
      continue;
    }
    const p = isPromptLine(l);
    if (p === null) continue;
    flushAgent();
    prior.push({ text: p, at: l.timestamp ?? '', start });
    history.push({ role: 'owner', text: p, at: l.timestamp ?? '' });
    start = false;
  }
  flushAgent();
  // The most recent turns up to 24 KB.
  const kept: HistoryTurn[] = [];
  let bytes = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const b = Buffer.byteLength(history[i]!.text);
    if (bytes + b > HISTORY_MAX_BYTES) {
      if (kept.length === 0) kept.unshift({ ...history[i]!, text: history[i]!.text.slice(-HISTORY_MAX_BYTES) });
      break;
    }
    bytes += b;
    kept.unshift(history[i]!);
  }
  return { prior, startBeforeTurn: start && prior.length > 0, history: kept, queued };
}

// ─── facts ──────────────────────────────────────────────────────────────────

/** The spans a fact quotes from its file: "…", “…”, `…`, branch names and commit shas. */
export function quotedSpans(fact: string): string[] {
  const out = new Set<string>();
  for (const re of [/"([^"]{3,})"/g, /“([^”]{3,})”/g, /`([^`]{3,})`/g]) for (const m of fact.matchAll(re)) out.add(m[1]!);
  for (const m of fact.matchAll(/\b(?:super|feat|fix)\/[a-z0-9][a-z0-9-]+\b/g)) out.add(m[0]);
  for (const m of fact.matchAll(/\b[0-9a-f]{7,40}\b/g)) if (/[a-f]/.test(m[0]) && /\d/.test(m[0])) out.add(m[0]);
  return [...out];
}

export function checkFact(fact: string, fileText: string | null): { spans: string[]; missing: string[] } {
  const spans = quotedSpans(fact);
  if (fileText === null) return { spans, missing: spans };
  return { spans, missing: spans.filter((s) => !fileText.includes(s)) };
}

// ─── the set ────────────────────────────────────────────────────────────────

export function caseSha(e: CaseExtract): string { return sha256(stableJson(e)); }

export function setSha(s: Pick<FixedSet, 'inputs' | 'cases' | 'scenarios'>): string {
  return sha256(stableJson({ inputs: s.inputs, cases: Object.fromEntries(Object.entries(s.cases).map(([k, v]) => [k, v.sha])), scenarios: s.scenarios }));
}

export class SetMismatch extends Error {}

/**
 * Refuse a comparison when any input or extract changed: every input file is re-hashed, every
 * extract re-hashed, and the set's own hash recomputed.
 */
export function verifySet(s: FixedSet, rehash: (path: string) => string | null = (p) => (existsSync(p) ? sha256File(p) : null)): void {
  const bad: string[] = [];
  for (const [path, sha] of Object.entries(s.inputs)) if (rehash(path) !== sha) bad.push(path);
  for (const [id, c] of Object.entries(s.cases)) if (caseSha(c.extract) !== c.sha) bad.push(`case ${id}`);
  if (setSha(s) !== s.sha) bad.push('set hash');
  if (bad.length) throw new SetMismatch(`The fixed set changed since it was written (${bad.length}: ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ' …' : ''}). Refusing to compare with the baseline.`);
}

export function readSet(path = setJsonPath()): FixedSet {
  return JSON.parse(readFileSync(path, 'utf-8')) as FixedSet;
}

interface Scenario { id: string; kind: string; caseId: string; mustKey?: string; fact?: string }

export function buildSet(log: (s: string) => void = console.log): FixedSet {
  const halves = ['train', 'sealed'] as const;
  const gold = halves.flatMap((h) => readJsonl<GoldRow>(join(goldDir(), `${h}.jsonl`)));
  const turns = new Map(halves.flatMap((h) => readJsonl<{ id: string; raw: string }>(join(goldDir(), `${h}.turns.jsonl`))).map((t) => [t.id, t.raw]));
  const tc = copyTranscripts(new Set(gold.map((g) => g.session)));
  log(`transcripts: ${tc.copied} copied now, ${tc.kept} already copied, ${tc.missing.length} missing${tc.missing.length ? `: ${tc.missing.join(', ')}` : ''}`);
  const vaults = legacyVaults();
  if (vaults.length === 0) throw new Error(`no legacy vaults under ${join(epochDir(), 'vaults')}: the set's S0 copy is missing.`);
  for (const v of vaults) if (!existsSync(join(s1Dir(v), '_dream_context'))) throw new Error(`S1 for ${v} is missing (${s1Dir(v)}).`);

  const inputs: Record<string, string> = {};
  const addInput = (p: string): void => { if (existsSync(p)) inputs[p] = sha256File(p); };
  for (const h of halves) { addInput(join(goldDir(), `${h}.jsonl`)); addInput(join(goldDir(), `${h}.turns.jsonl`)); }
  addInput(join(epochDir(), 'behaviour', 'scenarios.json'));
  for (const v of vaults) {
    addInput(join(s0Dir(v), 'FINGERPRINT.json')); addInput(join(s0Dir(v), 'births.json'));
    addInput(join(s1Dir(v), 'births.json'));
  }
  addInput(join(fixedDir(), 'S1', 'T1.txt'));

  const tcache = new Map<string, TLine[]>();
  const cases: FixedSet['cases'] = {};
  for (const g of gold) {
    const tpath = join(transcriptsDir(), `${g.session}.jsonl`);
    addInput(tpath);
    if (!tcache.has(g.session)) tcache.set(g.session, existsSync(tpath) ? readTranscript(tpath) : []);
    const sess = extractSession(tcache.get(g.session)!, g.record_uuid, g.at);
    const mustKeys = Object.entries(g.labels).filter(([, v]) => v === 2).map(([k]) => k);
    const own = mustKeys.filter((k) => !k.includes('::'));
    const clone = turnClone({ id: g.id, vault: g.vault, at: g.at, mustKeys: own }, { dryRun: true });
    const must: CaseExtract['must'] = { ...clone.must };
    for (const k of mustKeys) if (k.includes('::')) must[k] = { rel: null, label: 'missing' };
    const extract: CaseExtract = {
      id: g.id, half: g.half, surface: g.surface, vault: g.vault, at: g.at, session: g.session,
      raw: turns.get(g.id) ?? g.text, ...sess, must, label: clone.label, nothingFits: g.nothing_fits === true,
      labelled: g.labels,
    };
    cases[g.id] = { extract, sha: caseSha(extract) };
  }

  // Behaviour scenarios (train): the fact against the turn-time must file.
  const scen = (JSON.parse(readFileSync(join(epochDir(), 'behaviour', 'scenarios.json'), 'utf-8')) as { scenarios: Scenario[] }).scenarios;
  const scenarios: ScenarioCheck[] = [];
  for (const s of scen) {
    if (s.kind === 'dispatch') continue;
    if (s.kind !== 'must' || !s.mustKey || !s.fact) { scenarios.push({ ...s, spans: [], missingSpans: [], mustRel: null, status: 'n/a' }); continue; }
    const c = cases[s.caseId]!.extract;
    const m = c.must[s.mustKey];
    let text: string | null = null;
    if (m?.rel) {
      // The turn-time text: build the case's clone into a scratch dir and read the file back.
      const r = turnClone({ id: `factcheck-${c.id}`, vault: c.vault, at: c.at, mustKeys: [s.mustKey] }, { outRoot: join(epochDir(), '..', 'dc-202611-t', '_factcheck') });
      try { text = readFileSync(join(r.root, m.rel), 'utf-8'); } catch { text = null; }
      execFileSync('rm', ['-rf', r.dir]);
    }
    const chk = checkFact(s.fact, text);
    scenarios.push({ ...s, spans: chk.spans, missingSpans: chk.missing, mustRel: m?.rel ?? null, status: !m?.rel || text === null ? 'no-must-file' : chk.missing.length ? 'rewrite' : 'kept' });
  }

  const set: FixedSet = { version: 1, createdAt: new Date().toISOString(), inputs, cases, scenarios, sha: '' };
  set.sha = setSha(set);
  return set;
}

export function labelShares(set: FixedSet): string[] {
  const lines: string[] = [];
  for (const half of ['train', 'sealed'] as const) {
    const per: Record<string, Record<string, number>> = {};
    const missing: string[] = [];
    let cases = 0;
    for (const { extract: e } of Object.values(set.cases)) {
      if (e.half !== half) continue;
      cases++;
      for (const [k, m] of Object.entries(e.must)) {
        const t = k.includes('::') ? 'peer' : k.split('/')[0]!;
        (per[t] ??= {})[m.label] = (per[t]![m.label] ?? 0) + 1;
        if (m.label === 'missing' && t !== 'peer') missing.push(k);
      }
    }
    lines.push(`${half}: ${cases} cases`);
    for (const [t, c] of Object.entries(per)) {
      const n = Object.values(c).reduce((a, b) => a + b, 0);
      const reach = n - (c.missing ?? 0);
      lines.push(`  ${t.padEnd(10)} must ${n}, reachable ${reach} (${Math.round((100 * reach) / n)}%): ${Object.entries(c).map(([l, k]) => `${l} ${k}`).join(', ')}`);
    }
    if (missing.length) lines.push(`  missing: ${missing.join(', ')}`);
  }
  const sc = set.scenarios.filter((s) => s.kind === 'must');
  lines.push(`behaviour must scenarios: ${sc.length}; kept ${sc.filter((s) => s.status === 'kept').length}, to rewrite ${sc.filter((s) => s.status === 'rewrite').length}, no turn-time must file ${sc.filter((s) => s.status === 'no-must-file').length} (expected dropped: at most ${sc.filter((s) => s.status !== 'kept').length})`);
  for (const s of sc.filter((x) => x.status !== 'kept')) lines.push(`  ${s.id} ${s.status}: ${s.missingSpans.join(' | ') || s.mustKey}`);
  return lines;
}

async function main(): Promise<void> {
  const a = new Args();
  if (a.has('verify')) {
    verifySet(readSet());
    console.log('set.json verified: every input and extract hash matches.');
    return;
  }
  const set = buildSet();
  for (const l of labelShares(set)) console.log(l);
  const train = Object.values(set.cases).filter((c) => c.extract.half === 'train');
  const q = train.reduce((n, c) => n + c.extract.queued, 0);
  const pri = train.map((c) => c.extract.prior.length).sort((x, y) => x - y);
  console.log(`train prior prompts: median ${pri[Math.floor(pri.length / 2)]}, max ${pri.at(-1)}, total ${pri.reduce((x, y) => x + y, 0)}; queued mid-turn messages ${q}`);
  if (a.has('write')) {
    write0600(setJsonPath(), JSON.stringify(set));
    console.log(`wrote ${setJsonPath()} (sha ${set.sha.slice(0, 12)})`);
  }
}

if (isMain(import.meta.url)) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
