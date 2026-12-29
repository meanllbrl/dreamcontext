/**
 * The member Scorecard's pure math (plan uye-karnesi D1, D17, D18): the shapes the scorecard route
 * returns, the bar tones, the trend word, the goal's direction and change, and a run's goal move.
 * No React, so the card and its tests share one truth.
 */

export type ModelStateName = 'running' | 'done' | 'failed' | 'no_text';

export interface ScoreVerdict { id: string; text: string; met: boolean | null; why?: string; by: 'model' | 'owner' }
export interface ScoreCheck { state: ModelStateName; attempts: number; lastError?: string; at: string; verdicts: ScoreVerdict[]; costUsd: number }
/** What happened, in the words of the agent that recorded his rating (plan puan-olay-satiri):
 *  shown beside his words, labelled as that agent's, never as his. */
export interface ScoreIncident { text: string; jobs?: string[]; by: string; byName: string; at: string }
export interface ScoreLesson {
  id: string; text: string; run: string; noteFold: string; at: string;
  status: 'active' | 'held' | 'undone' | 'replaced'; flags?: string[];
  /** Absent: the rating's note; `c:<id>`: a correction's (W3 C17). */
  slot?: string;
  incident?: ScoreIncident;
}
/** The rule a Super lesson stands against (plan super-yildiz D7): `rule` = it bends that rule and is
 *  held, `dup` = it only repeats it and nothing was added. Null for any other lesson. */
export function ruleFlagOf(l: Pick<ScoreLesson, 'flags'>): { kind: 'rule' | 'dup'; id: string } | null {
  for (const f of l.flags ?? []) {
    const m = /^(rule|dup):(.+)$/.exec(f);
    if (m) return { kind: m[1] as 'rule' | 'dup', id: m[2] };
  }
  return null;
}

/** The incident line a lesson shows: its words' current one (the note's or its correction's), else
 *  the one it was written with. */
export function lessonIncidentOf(l: Pick<ScoreLesson, 'run' | 'slot' | 'incident'>, ratings: Record<string, ScoreRating | undefined>): ScoreIncident | undefined {
  const r = ratings[l.run];
  const live = !r ? undefined : l.slot?.startsWith('c:') ? r.corrections?.find((c) => c.id === l.slot!.slice(2))?.incident : r.incident;
  return live ?? l.incident;
}
/** His words a lesson came from: the note's, or its correction's. */
export function lessonWordsOf(l: Pick<ScoreLesson, 'run' | 'slot'>, ratings: Record<string, ScoreRating | undefined>): string | undefined {
  const r = ratings[l.run];
  if (!r) return undefined;
  // His words, never his agent's reading of them (owner 2026-12-16): that one's source is its quote.
  const src = l.slot?.startsWith('c:') ? r.corrections?.find((c) => c.id === l.slot!.slice(2)) : r;
  if (!src) return undefined;
  return src.noteBy === 'agent' ? src.noteQuote : src.note;
}
/** W3 E13: his words an agent recorded beside his own note. */
export interface ScoreCorrection {
  id: string; note: string; quoteTurn: string; at: string;
  /** The note is the agent's reading of his words (what happened, why), not the words. */
  noteBy?: 'agent';
  /** His exact words the reading read (with `noteBy: agent`). */
  noteQuote?: string;
  draft?: { state: ModelStateName; attempts: number; lastError?: string } | null;
  incident?: ScoreIncident;
}
export interface ScoreRating {
  stars: number; note?: string; firstAt: string; at: string; by: 'owner' | 'super' | 'session';
  /** The note is the recording agent's short reading (what happened, why those stars). */
  noteBy?: 'agent';
  /** His exact words the reading read; `quote` is the current stars' proof. */
  noteQuote?: string;
  quote?: string; title: string; runAt: string; status: string;
  project: { key: string; vault: string; name: string };
  draft?: { state: ModelStateName; attempts: number; lastError?: string } | null;
  /** W3 E5: where his rating came from; only Telegram is shown. */
  via?: 'mac' | 'telegram' | 'super';
  /** W3 E12: the Super's reading of his words, never his own number. */
  judged?: true;
  /** W3 E9: a job the main Super handed the member. */
  viaSuper?: true;
  corrections?: ScoreCorrection[];
  /** What it is about (plan serbest-puan); absent: a run. */
  subject?: 'chat' | 'general';
  incident?: ScoreIncident;
}
export interface ScoreCriterion { id: string; text: string; at: string; removedAt?: string }
export interface ScoreRun {
  key: string; runKey: string; title: string; startedAt: string; lastAt: string; status: string | null;
  rating: ScoreRating | null; check: ScoreCheck | null; lessons: ScoreLesson[];
  /** W3 E2: the run's request state now (`open` draws the chat row; past its window `none`). */
  ask?: AskState;
  /** W3 E9: a rated job of the main Super, from its snapshot. */
  viaSuper?: true;
  /** A rating of a chat reply or of the member in general, from its snapshot (plan serbest-puan). */
  subject?: 'chat' | 'general';
}
/** One of the member's chat replies the Rate window offers (plan serbest-puan). */
export interface ScoreReply { key: string; runKey: string; title: string; at: string; rated: boolean }
export interface ScorePoint { t: string; v: number }
export interface ScoreGoal {
  insight: string; project: { key: string; vault: string; name: string }; here: boolean;
  baseline?: number; target?: number; linkedAt?: string; gone?: boolean;
  title?: string; latest?: number; part?: string | null; unit?: string | null; points?: ScorePoint[];
}
export interface ScorecardData {
  card: { criteria: ScoreCriterion[]; ratings: Record<string, ScoreRating>; checks: Record<string, ScoreCheck>; lessons: ScoreLesson[] };
  runs: ScoreRun[];
  nextBefore: string | null;
  trend: { average: number | null; before: number | null; bars: number[]; count: number };
  ownerBlockChars: number;
  blockWarnChars: number;
  goal: ScoreGoal | null;
  /** Every insight of this project (D16): `numeric` ones can be the main goal, any can be watched. */
  candidates: WatchCandidate[];
  /** The goal as the watch view reads it (plan uye-insight-izleme C7); absent on an older server. */
  goalRow?: (WatchFactsData & { insight: string; project: WatchProject }) | ({ insight: string; project: WatchProject; here: false; title: string }) | null;
  /** What the member watches besides its goal, in the order they were bound. */
  watch?: WatchRowData[];
  phone: boolean;
  damaged?: string;
  /** W3 C9: runs that ask to be rated right now ("N to rate"), counted on the server. */
  toRate?: number;
  /** The card's run-key prefix: '' for a project member, `<projectKey>/` for a global one. */
  prefix?: string;
  /** The member's chat replies of the last two weeks (first page only), newest first. */
  replies?: ScoreReply[];
  /** The Super only (plan super-yildiz D7): the words of each of his rules its held lessons name. */
  rules?: Record<string, string>;
}

// ─── What the member watches (plan uye-insight-izleme C2/C9): MIRROR of scorecard-ops `WatchRow` ──

export interface WatchCandidate { slug: string; title: string; latest: number | null; part?: string | null; unit: string | null; numeric: boolean }
export interface WatchProject { key: string; vault: string; name: string }
export interface WatchFactsData {
  here: true; gone: boolean; title: string; numeric: boolean; latest: number | null; part?: string | null; unit: string | null;
  fetchedAt: string | null; freshness: 'fresh' | 'stale' | 'never'; ttlMinutes: number;
  error: string | null; errorAt: string | null; points: ScorePoint[];
}
interface WatchBase { insight: string; project: WatchProject; title: string; by: 'owner' | 'member'; at: string }
export type WatchRowData = (WatchBase & WatchFactsData) | (WatchBase & { here: false });

export type WatchRowState = 'fresh' | 'stale' | 'never' | 'failed' | 'gone' | 'elsewhere';

/** The one state a watched row is drawn in: elsewhere and gone first, then a failed last sync, then
 *  the Lab's own freshness. Whether it has a single number is separate (`numeric`). */
export function watchRowState(row: WatchRowData): WatchRowState {
  if (!row.here) return 'elsewhere';
  if (row.gone) return 'gone';
  if (row.error) return 'failed';
  return row.freshness;
}

/** The picker's rows: this project's insights that are neither the goal nor already watched. */
export function watchPickable(candidates: readonly WatchCandidate[], goal: { insight: string; here: boolean } | null, watch: readonly WatchRowData[]): WatchCandidate[] {
  const taken = new Set(watch.filter((w) => w.here).map((w) => w.insight));
  if (goal?.here) taken.add(goal.insight);
  return candidates.filter((c) => !taken.has(c.slug));
}

// ─── Rating requests (W3 E2): MIRROR of src/lib/agents/scorecard.ts, held equal by a drift test ──

/** A run asks to be rated for 72 hours from its end. */
export const RATE_ASK_TTL_MS = 72 * 3_600_000;

export type AskState = 'open' | 'rated' | 'none';

/** THE rule every request surface reads (MIRROR of `askState` in src/lib/agents/scorecard.ts). */
export function askState(facts: { eligible: boolean; endedAt: string } | null | undefined, rating: unknown, nowMs: number): AskState {
  if (rating) return 'rated';
  if (!facts || !facts.eligible) return 'none';
  const end = Date.parse(facts.endedAt);
  return Number.isFinite(end) && nowMs < end + RATE_ASK_TTL_MS ? 'open' : 'none';
}

/** The card's key for a chat run (`<source>::<runId>`): a global member's carry its project prefix. */
export function ratingKeyOf(sessionKey: string, prefix: string | undefined): string {
  return `${prefix ?? ''}${sessionKey}`;
}

/**
 * The session key (`chat:<session>#<ms>`, prefix off) of the rating of the chat reply written at
 * `ts`, or null. The server keys a reply by its transcript time, which a replayed reply's `ts`
 * is; the session part is left out because the Super's pane spans several conversations keyed by
 * its pin, which the chat does not hold. `known` (the key the Rate window's answer named) wins:
 * a reply still live carries the client's clock, not the transcript's.
 */
export function chatRatingKeyAt(ratings: Record<string, unknown>, prefix: string | undefined, ts: number, known?: string | null): string | null {
  const head = `${prefix ?? ''}chat:`;
  if (known && known.startsWith(head) && ratings[known]) return known.slice((prefix ?? '').length);
  if (!(ts > 0)) return null;
  const tail = `#${ts}`;
  for (const k of Object.keys(ratings)) if (k.startsWith(head) && k.endsWith(tail)) return k.slice((prefix ?? '').length);
  return null;
}

/** Bars: 2 stars or less low (danger), 3 mid (muted), 4 or more high (accent). */
export function barTone(stars: number): 'low' | 'mid' | 'high' {
  return stars <= 2 ? 'low' : stars === 3 ? 'mid' : 'high';
}

/** "Up from X two weeks ago", or down, or same; null when there is no earlier set. */
export function trendWord(average: number | null, before: number | null): 'up' | 'down' | 'same' | null {
  if (average === null || before === null) return null;
  return average > before ? 'up' : average < before ? 'down' : 'same';
}

export const TERMINAL = new Set(['ok', 'failed', 'stopped', 'skipped']);

/** A finished run with no rating (the tile's "N to rate"). */
export function unratedCount(runs: readonly ScoreRun[]): number {
  return runs.filter((r) => !r.rating && r.status !== null && TERMINAL.has(r.status)).length;
}

/** The newest finished run: the one the empty tile offers to rate. */
export function latestRateable(runs: readonly ScoreRun[]): ScoreRun | null {
  return runs.find((r) => r.status !== null && TERMINAL.has(r.status)) ?? null;
}

/** Target below baseline: lower is better. */
export function lowerIsBetter(g: Pick<ScoreGoal, 'baseline' | 'target'>): boolean {
  return typeof g.baseline === 'number' && typeof g.target === 'number' && g.target < g.baseline;
}

/** The change against the baseline: in % (or the absolute change when the baseline is 0), and whether it is good. */
export function goalChange(g: ScoreGoal): { pct: number | null; abs: number; good: boolean } | null {
  if (typeof g.latest !== 'number' || typeof g.baseline !== 'number') return null;
  const abs = g.latest - g.baseline;
  const pct = g.baseline === 0 ? null : (abs / Math.abs(g.baseline)) * 100;
  return { pct, abs, good: lowerIsBetter(g) ? abs <= 0 : abs >= 0 };
}

/** A run's local calendar day, `YYYY-MM-DD`. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * The goal's move across one run (D18): the value at the first daily point dated after the run's
 * local day, minus the value at the last point on or before it. Only for daily `YYYY-MM-DD`
 * points, and only when both exist. Never claims cause: the card says "goal ▼ $0.90".
 */
export function goalMoveForRun(points: readonly ScorePoint[], runAt: string, lowerBetter: boolean): { delta: number; good: boolean } | null {
  const day = localDay(runAt);
  if (!day) return null;
  const daily = points.filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.t) && Number.isFinite(p.v)).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  if (daily.length !== points.length) return null;
  let before: ScorePoint | null = null;
  let after: ScorePoint | null = null;
  for (const p of daily) {
    if (p.t <= day) before = p;
    else if (!after) after = p;
  }
  if (!before || !after) return null;
  const delta = after.v - before.v;
  return { delta, good: lowerBetter ? delta <= 0 : delta >= 0 };
}

/** "3 of 3 checks met", counted on judged lines only: a line left unset (his tap) is in neither number. */
export function checksMet(c: ScoreCheck | null): { met: number; total: number } | null {
  if (!c || c.state !== 'done') return null;
  const known = c.verdicts.filter((v) => v.met !== null);
  if (known.length === 0) return null;
  return { met: known.filter((v) => v.met === true).length, total: known.length };
}

/** A tapped verdict chip cycles met, not met, unset (D14). */
export function nextVerdict(met: boolean | null): boolean | null {
  return met === true ? false : met === false ? null : true;
}

/** A number as the insight shows it: its unit (a leading currency sign) and at most two decimals. */
export function formatValue(v: number, unit: string | null | undefined): string {
  const n = Math.abs(v) >= 100 ? v.toFixed(0) : String(Math.round(v * 100) / 100);
  if (!unit) return n;
  return /^[$€£₺¥]$/.test(unit) ? `${v < 0 ? '-' : ''}${unit}${n.replace('-', '')}` : `${n} ${unit}`;
}
