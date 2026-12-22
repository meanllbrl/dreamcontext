// One prompt-hook output -> a `Delivered` record, or a problem (plan hafiza-en-iyi C5). Pure: no IO.
//
// Exports (stable, W2 lanes import them by these names):
//   parseDelivery(stdout, shimRecords, meta) -> Delivered | Problem
//   HookRunMeta                                 what the runner knew about the hook process
//   isJudgeCall(record)                         a shim record that is the recall judge's call
//   judgeCandidates(prompt)                     the `path:` of every `<candidate>` in a judge prompt
//   textOf(stdout, shape)                       the text the model reads (Codex: the JSON's additionalContext)
//
// The blocks it reads, as the three measured builds print them (pinned by
// tests/fixtures/memory-bench/hook-outputs/build-{a,b,c}.txt):
//   — Memory recall (<label>, top N) —        entries `  [type] rel  (size)` (full) or
//                                             `  [type] rel — title[  (size)]` (one line); judged builds
//                                             write `[type · must]` for a must pick
//   — Connected peers (live read, top N) —    entries `  [type] <vault>::<rel>`
//   — Project patterns (N triggered) —        `┌─ BEGIN PROJECT DOCUMENT — <name>  (<rel>)` … `└─ END PROJECT DOCUMENT`,
//                                             then pointer lines `    <rel>  (<name>)`
//   Before you answer him (…):                rule lines `- <headline> [<id>(, …)](: text)`, the more-line skipped
//   → SKILL: <name> (…)                       one per named project skill (the fix branch on)
//
// Judge fields: when the build made no judge call on the turn (build A always; any build on a machine
// turn) `judged` is 'absent' and candidates, judgeInputHasTopic and judgeMs are null: not applicable.
// A problem, never an empty success: a non-zero exit, a timeout, an empty output, output that is not the
// Codex JSON it must be, a block header with fewer entries than it announces, or a pattern document
// that never closes.

import type { Delivered, DeliveredFile, JudgedState, PeerFile, Problem, ShimRecord } from './schema.js';

export interface HookRunMeta {
  exit: number | null;
  ms: number;
  timedOut?: boolean;
  shape: 'claude' | 'codex';
  /** The case's vault: own-vault files are delivered as this vault's. */
  vault: string;
  /** The hook's stderr (its DREAMCONTEXT_RECALL_TIMING=1 lines tell the judge's outcome). */
  stderr?: string;
  /** The turn's topic (an About/Reply/card/task header's subject); null when it has none. */
  topic?: string | null;
  /** The surface prints no must line (the Super's own chat): empty output is a delivery of nothing, not a problem. */
  silentOk?: boolean;
  /** Bytes of the hook's stdin input. */
  inputBytes?: number;
}

/**
 * A hook input past this many bytes reached builds before c47829827 as nothing (fd 0 non-blocking, the
 * read stopped at EAGAIN after the pipe's first 8 KB), so they printed nothing: that is the build's real
 * delivery (nothing), not a harness problem. Reproduced on the installed 0.41.23 CLI, 20 Nov.
 */
export const LOST_INPUT_BYTES = 8192;

const RECALL_HEADER = /^— Memory recall \((.+), top (\d+)\) —$/;
const PEERS_HEADER = /^— Connected peers \(live read, top (\d+)\) —$/;
const PATTERNS_HEADER = /^— Project patterns \((\d+) triggered\) —$/;
const RULES_HEADER = /^Before you answer him\b.*:$/;
/** `  [type] rel`, `  [type · must] rel  (3k chars)`, `  [type] rel — Title  (2k chars)`. */
/**
 * What ends a recall or peers block besides its blank line: the next block's header. A file's excerpt
 * (build A's Why lines) can hold a line at column 0, which is still inside the block.
 */
const BLOCK_END = /^(?:— |⛔|If this work rests on |#|\[[A-Z])/;
/** Another dreamcontext block's header: ends a block at once. A `#` or `[X` line ends it only once every
 * announced file has arrived, since an excerpt can hold a changelog heading (`### 2026-10-23 - …`) at column 0. */
const HARD_BLOCK_END = /^(?:— |⛔|If this work rests on )/;
const blockEnds = (e: string, got: number, want: number): boolean =>
  e.trim() === '' || HARD_BLOCK_END.test(e) || (got >= want && BLOCK_END.test(e));
const ENTRY = /^ {2}\[([\w-]+)(?: · must)?\] (\S+)(?: — (.*?))?(?: {2}\([^)]*\))?$/;
const SKILL_LINE = /^→ SKILL: (\S(?:.*?\S)?) \(/;
const RULE_LINE = /^- .*\[([A-Za-z0-9_-]+)(?:, [^\]]*)?\](?::.*)?$/;
const BEGIN_DOC = /^ {2}┌─ BEGIN PROJECT DOCUMENT — .*? {2}\((.+)\)$/;
const END_DOC = /^ {2}└─ END PROJECT DOCUMENT$/;
const POINTER = /^ {4}(\S+\.md) {2}\(.*\)$/;

/** The text the model reads: Codex prints JSON whose `additionalContext` is the text; null = not that JSON. */
export function textOf(stdout: string, shape: 'claude' | 'codex'): string | null {
  if (shape === 'claude') return stdout;
  const t = stdout.trim();
  if (t === '') return '';
  try {
    const v = JSON.parse(t) as { hookSpecificOutput?: { additionalContext?: unknown }; additionalContext?: unknown; systemMessage?: unknown };
    const c = v.hookSpecificOutput?.additionalContext ?? v.additionalContext ?? v.systemMessage;
    return typeof c === 'string' ? c : null;
  } catch { return null; }
}

export const isJudgeCall = (r: ShimRecord): boolean => /<candidate id="c\d+">/.test(r.prompt);

export function judgeCandidates(prompt: string): string[] {
  const out: string[] = [];
  const re = /<candidate id="c\d+">\npath: ([^\n]+)\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prompt)) !== null) out.push(m[1]!.trim());
  return out;
}

/** The last `{"judged": …}` timing line of the hook's stderr. */
function judgedLine(stderr: string | undefined): { judged: string; picked: number } | null {
  if (!stderr) return null;
  for (const l of stderr.split('\n').reverse()) {
    const t = l.trim();
    if (!t.startsWith('{"judged"')) continue;
    try { const v = JSON.parse(t) as { judged?: unknown; picked?: unknown }; if (typeof v.judged === 'string') return { judged: v.judged, picked: Number(v.picked) || 0 }; } catch { /* not ours */ }
  }
  return null;
}

function judgedState(calls: readonly ShimRecord[], stderr: string | undefined, delivered: number): JudgedState {
  if (calls.length === 0) return 'absent';
  const line = judgedLine(stderr);
  if (line) {
    if (line.judged === 'picked') return line.picked > 0 ? 'picked' : 'none';
    if (line.judged === 'judge_timeout' || line.judged === 'judge_no_time') return 'late';
    if (line.judged === 'judge_unusable' || line.judged === 'judge_failed') return 'unusable';
    return 'none';
  }
  const last = calls[calls.length - 1]!;
  if (last.outcome === 'timeout') return 'late';
  if (last.outcome !== 'answered') return 'unusable';
  return delivered > 0 ? 'picked' : 'none';
}

export function parseDelivery(stdout: string, shimRecords: readonly ShimRecord[], meta: HookRunMeta): Delivered | Problem {
  if (meta.timedOut) return { problem: `hook timed out after ${Math.round(meta.ms)} ms` };
  if (meta.exit !== 0) return { problem: `hook exit ${meta.exit}${meta.stderr ? `: ${meta.stderr.trim().slice(0, 200)}` : ''}` };
  const text = textOf(stdout, meta.shape);
  if (text === null) return { problem: 'codex output is not the hook JSON' };
  const lostInput = text.trim() === '' && (meta.inputBytes ?? 0) > LOST_INPUT_BYTES;
  if (text.trim() === '' && !meta.silentOk && !lostInput) return { problem: `hook printed nothing (every prompt turn prints at least its dispatch line)${meta.stderr?.trim() ? `; stderr: ${meta.stderr.trim().slice(-300)}` : ''}` };

  const lines = text.split('\n');
  const files: DeliveredFile[] = [];
  const peerFiles: PeerFile[] = [];
  const skills: string[] = [];
  const rules: string[] = [];
  const patterns: string[] = [];
  let recallHeader: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const t = l.trim();

    let m = RECALL_HEADER.exec(t);
    if (m && l === t) {
      recallHeader = m[1]!;
      const want = Number(m[2]);
      let got = 0;
      for (let j = i + 1; j < lines.length; j++) {
        const e = lines[j]!;
        if (blockEnds(e, got, want)) break;
        const en = ENTRY.exec(e);
        if (en) { files.push({ rel: en[2]!, vault: meta.vault, form: en[3] === undefined ? 'full' : 'line' }); got++; }
      }
      if (got < want) return { problem: `recall block announces ${want} files, ${got} follow (output cut)` };
      continue;
    }

    m = PEERS_HEADER.exec(t);
    if (m && l === t) {
      const want = Number(m[1]);
      let got = 0;
      for (let j = i + 1; j < lines.length; j++) {
        const e = lines[j]!;
        if (blockEnds(e, got, want)) break;
        const en = ENTRY.exec(e);
        if (!en) continue;
        const at = en[2]!.indexOf('::');
        if (at > 0) { peerFiles.push({ vault: en[2]!.slice(0, at), rel: en[2]!.slice(at + 2) }); got++; }
      }
      if (got < want) return { problem: `peers block announces ${want} files, ${got} follow (output cut)` };
      continue;
    }

    m = PATTERNS_HEADER.exec(t);
    if (m && l === t) {
      const want = Number(m[1]);
      const found: string[] = [];
      let open = false;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const e = lines[j]!;
        if (/^\S/.test(e) && !open) break;
        if (open) { if (END_DOC.test(e)) open = false; continue; }
        const b = BEGIN_DOC.exec(e);
        if (b) { found.push(b[1]!); open = true; continue; }
        const ptr = POINTER.exec(e);
        if (ptr) found.push(ptr[1]!);
      }
      if (open) return { problem: 'a project pattern document never closes (output cut)' };
      const uniq = [...new Set(found)];
      if (uniq.length < want) return { problem: `patterns block announces ${want} patterns, ${uniq.length} follow (output cut)` };
      patterns.push(...uniq);
      i = j - 1;
      continue;
    }

    if (RULES_HEADER.test(t) && l === t) {
      let got = 0;
      for (let j = i + 1; j < lines.length; j++) {
        const e = lines[j]!;
        if (!e.startsWith('- ')) break;
        if (e.startsWith('- … ')) continue;
        const r = RULE_LINE.exec(e);
        if (r) { rules.push(r[1]!); got++; }
      }
      if (got === 0 && !lines[i + 1]?.startsWith('- … ')) return { problem: 'rules header with no rule line (output cut)' };
      continue;
    }

    const s = SKILL_LINE.exec(l);
    if (s) skills.push(s[1]!);
  }

  const calls = shimRecords.filter(isJudgeCall);
  const judged = judgedState(calls, meta.stderr, files.length);
  const noJudge = judged === 'absent';
  const candidates = noJudge ? null : [...new Set(calls.flatMap((c) => judgeCandidates(c.prompt)))];
  const topic = meta.topic?.trim();
  const judgeInputHasTopic = noJudge || !topic ? null : calls.some((c) => c.prompt.toLowerCase().includes(topic.toLowerCase()));
  const usd = shimRecords.reduce((a, r) => a + (Number.isFinite(r.usd) ? r.usd : 0), 0);

  return {
    ...(lostInput ? { lostInput: true as const } : {}),
    files: dedupe(files, (f) => `${f.vault}\u0000${f.rel}`),
    skills: [...new Set(skills)],
    rules: [...new Set(rules)],
    patterns,
    peerFiles: dedupe(peerFiles, (f) => `${f.vault}\u0000${f.rel}`),
    recallHeader,
    modelCalls: shimRecords.length,
    judged,
    candidates,
    judgeInputHasTopic,
    chars: text.length,
    ms: Math.max(0, Math.round(meta.ms)),
    judgeMs: noJudge ? null : calls.reduce((a, c) => a + c.ms, 0),
    usd,
    exit: 0,
  };
}

function dedupe<T>(xs: readonly T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; });
}
