/**
 * An agent's own search, judged (`memory recall --judge`): the per-message pipeline of
 * {@link judgedRecall} applied to the query an agent typed. Free candidates on this Mac (BM25 + local e5,
 * or the cloud index on a cloud-tier vault), the passage the dense search ranks best, and one Haiku call
 * with the search prompt. Patterns are candidates (an agent that searches is often after one).
 *
 * Measured on real agent queries (scripts/memory-eval/agent-recall.ts; the numbers are in the feature PRD
 * memory-recall-bm25 § Judged agent search).
 */
import { docLevel, type CorpusDoc, type CorpusType } from './recall.js';
import { buildCorpusCached } from './recall-corpus-cache.js';
import { judgedRecall, type JudgedHit, type JudgedOutcome, type DenseChannel } from './recall-judged.js';
import { JUDGE_TIMEOUT_MS, type RunJudgeOpts, type runJudge } from './recall-judge.js';
import type { RecallTier } from './recall-cloud-config.js';

export interface AgentJudged {
  /** `picked` = the judge decided (maybe nothing); anything else = no judgement, the caller falls back. */
  outcome: JudgedOutcome;
  /** Must (2) and helps (1) picks, must first. */
  picks: JudgedHit[];
  /** "Might help" (0.5) picks: one line each. */
  related: JudgedHit[];
  channel: DenseChannel;
  /** How many candidates the judge read. */
  candidates: number;
  usd: number;
  searchMs: number;
  judgeMs: number;
  cause?: string;
}

export interface AgentJudgedOpts {
  tier: RecallTier;
  types?: CorpusType[];
  minLevel?: number;
  home?: string;
  now?: Date;
  /** The "needed when" lines of each candidate (when-lines.ts). */
  whenLines?: (key: string) => readonly string[] | null | undefined;
  judge?: RunJudgeOpts & { run?: typeof runJudge };
  /** The corpus (tests); default the vault's cached corpus. */
  corpus?: CorpusDoc[];
}

/** Judge one agent search. Never throws: a failed judge comes back as its outcome with no picks. */
export async function agentJudgedRecall(root: string, query: string, o: AgentJudgedOpts): Promise<AgentJudged> {
  const corpus = o.corpus ?? buildCorpusCached(root);
  const types = o.types && o.types.length ? new Set<string>(o.types) : null;
  const minLevel = o.minLevel;
  const exclude = (types || minLevel)
    ? (d: CorpusDoc): boolean => (types !== null && !types.has(d.type)) || (minLevel !== undefined && docLevel(d) < minLevel)
    : undefined;
  const r = await judgedRecall(query, null, corpus, root, {
    tier: o.tier, search: true, withPatterns: true, deliverMin: 0.5, forceJudge: true,
    deadlineAt: Date.now() + JUDGE_TIMEOUT_MS,
    ...(o.home ? { home: o.home } : {}), ...(o.now ? { now: o.now } : {}), ...(exclude ? { exclude } : {}),
    ...(o.whenLines ? { whenLines: o.whenLines } : {}), ...(o.judge ? { judge: o.judge } : {}),
  });
  return {
    outcome: r.outcome,
    picks: r.hits.filter((h) => h.level >= 1),
    related: r.hits.filter((h) => h.level < 1),
    channel: r.channel, candidates: r.shown.length, usd: r.usd, searchMs: r.searchMs, judgeMs: r.judgeMs,
    ...(r.cause ? { cause: r.cause } : {}),
  };
}
