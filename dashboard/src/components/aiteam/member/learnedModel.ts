import { useMemo } from 'react';
import { useAgentAmendments, useMemberRules, type AgentAmendment, type MemberRule } from '../../../hooks/useAgents';
import { useScorecard } from '../../../hooks/useScorecard';
import type { ScoreCriterion, ScoreLesson, ScorecardData } from '../../../lib/scorecardModel';

/**
 * What a member follows because of the owner or the Super Agent (plan uye-profil A, item 3): one
 * list, newest first, out of the four places it is kept today: his member rules (`dreamcontext
 * learn --scope member`), the changes to its instructions (amendments, each written by `by`), his
 * own "what good looks like" notes and the lessons his ratings' notes became, and a low rating
 * still without a note (a note becomes a lesson). Each row knows its filter and its Undo.
 */
export type LearnedFilter = 'all' | 'yours' | 'fixes' | 'ratings';
export const LEARNED_FILTERS: readonly LearnedFilter[] = ['all', 'yours', 'fixes', 'ratings'];

export type LearnedItem =
  | { kind: 'rule'; key: string; at: string; filter: 'yours'; rule: MemberRule }
  | { kind: 'note'; key: string; at: string; filter: 'yours'; note: ScoreCriterion }
  | { kind: 'amendment'; key: string; at: string; filter: 'yours' | 'fixes'; amendment: AgentAmendment }
  | { kind: 'lesson'; key: string; at: string; filter: 'ratings'; lesson: ScoreLesson; run: string }
  | { kind: 'rating'; key: string; at: string; filter: 'ratings'; run: string; title: string; stars: number };

/** A rating at or under this many stars without a note still asks for one. */
export const NOTE_ASK_STARS = 2;

export function learnedItems(
  rules: readonly MemberRule[] | undefined,
  amendments: readonly AgentAmendment[] | undefined,
  score: Pick<ScorecardData, 'card' | 'runs'> | undefined,
): LearnedItem[] {
  const out: LearnedItem[] = [];
  for (const r of rules ?? []) if (r.status === 'active') out.push({ kind: 'rule', key: `rule:${r.id}`, at: r.at, filter: 'yours', rule: r });
  for (const a of amendments ?? []) {
    out.push({ kind: 'amendment', key: `amend:${a.id}`, at: a.at, filter: a.by === 'owner' ? 'yours' : 'fixes', amendment: a });
  }
  if (score) {
    for (const c of score.card.criteria) if (!c.removedAt) out.push({ kind: 'note', key: `note:${c.id}`, at: c.at, filter: 'yours', note: c });
    const lessonRuns = new Set<string>();
    for (const l of score.card.lessons) {
      if (l.status !== 'active' && l.status !== 'held') continue;
      lessonRuns.add(l.run);
      out.push({ kind: 'lesson', key: `lesson:${l.id}`, at: l.at, filter: 'ratings', lesson: l, run: l.run });
    }
    for (const [run, r] of Object.entries(score.card.ratings)) {
      if (r.judged || r.note || lessonRuns.has(run) || r.stars > NOTE_ASK_STARS) continue;
      out.push({ kind: 'rating', key: `rating:${run}`, at: r.at, filter: 'ratings', run, title: r.title, stars: r.stars });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** Rows still in force: a change he took back stays in the list (its trace) but is not counted. */
export function liveLearned(items: readonly LearnedItem[]): LearnedItem[] {
  return items.filter((i) => !(i.kind === 'amendment' && (i.amendment.revertedAt || i.amendment.created)));
}

export function filterLearned(items: readonly LearnedItem[], f: LearnedFilter): LearnedItem[] {
  return f === 'all' ? [...items] : items.filter((i) => i.filter === f);
}

/** The Learned tab's list and its reads (each read fails on its own: the rest still show). */
export function useLearned(slug: string) {
  const rules = useMemberRules(slug);
  const amendments = useAgentAmendments(slug);
  const score = useScorecard(slug);
  const items = useMemo(() => learnedItems(rules.data, amendments.data, score.data), [rules.data, amendments.data, score.data]);
  const failed = !!(rules.error || amendments.error || (score.error && !score.data));
  const pending = rules.isPending && amendments.isPending && score.isPending;
  return { items, failed, pending, score: score.data, refetch: () => { void rules.refetch(); void amendments.refetch(); void score.refetch(); } };
}

/** The tab bar's count: rows in force, or null before any read landed. */
export function useLearnedCount(slug: string): number | null {
  const l = useLearned(slug);
  return l.pending ? null : liveLearned(l.items).length;
}

/** A why the CLI or the store writes for itself (a trace, never a reason he gave). */
const TRACE_WHY = /^(edited (with `|by the owner)|created (this member|the routine))/;

/**
 * What a change says on its row: its first added line (what the member follows now, list and
 * heading marks dropped) and the reason, without the quote the store glues on (the row shows his
 * words on their own line) and without a trace the CLI wrote for itself.
 */
export function amendmentText(a: Pick<AgentAmendment, 'why' | 'changes' | 'quote'>, diff: (before: string, after: string) => Array<{ added: boolean; text: string }>): { what: string; why: string | null } {
  let what = '';
  for (const c of a.changes) {
    const line = diff(c.before, c.after).find((l) => l.added && l.text.trim());
    if (line) { what = line.text.trim().replace(/^(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/, ''); break; }
  }
  const glued = a.quote ? ` · “${a.quote}”` : '';
  let why = (a.why ?? '').trim();
  if (glued && why.endsWith(glued)) why = why.slice(0, -glued.length).trim();
  const reason = why && !TRACE_WHY.test(why) ? why : null;
  return what ? { what, why: reason } : { what: reason ?? '', why: null };
}

/** Who changed it, in his words: him, the Super Agent (or an in-app session), or the member itself. */
export function amendmentSource(a: Pick<AgentAmendment, 'by' | 'changes' | 'created'>, name: string, t: (k: string) => string): string {
  const routine = a.changes.some((c) => c.field === 'job');
  if (a.by === 'owner') return t('superStage.member.learned.src.you');
  if (a.by === 'agent') return t(a.created ? 'superStage.member.learned.src.agentCreated' : 'superStage.member.learned.src.agent').replace('{name}', name);
  return t(routine ? 'superStage.member.learned.src.superRoutine' : 'superStage.member.learned.src.super');
}
