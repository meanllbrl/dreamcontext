/** MIRRORED from `src/lib/usage-report.ts` (`StatsWire`): the dashboard cannot import from `src/`. */
export type StatsRange = '24h' | '7d' | '30d' | '90d';
export type StatsTab = 'cost' | 'tokens' | 'limits' | 'dc';

export interface SpendRow {
  alias?: string; key: string; label: string;
  /** The usage record's stored tool id (`claude`, `codex`, and `antigravity` for Gemini, D2), or null for a project row. */
  tool: string | null; sub?: string; tokens: number; cost: number | null;
  trend?: number[]; cacheHit?: number; priceSource?: 'yours' | 'list' | 'none'; price?: number[] | null;
}
export interface SleepSpecialist { name: string; model: string; effort: string | null; tokens: number; cost: number }
export interface SleepRun {
  id: string; session: string; project: string; account: string; accountLabel: string; trigger: 'you' | 'background' | 'automation';
  start: number; end: number; tokens: number; cost: number; debtBefore: number | null; debtAfter: number | null; reportedCostUsd: number | null;
  specialists: SleepSpecialist[]; estWindowShare: number | null; estLimitPoints: number | null;
}
export interface LimitWindow {
  kind: 'session' | 'weekly'; account: string; accountLabel: string; start: number; end: number; cost: number; sleepCost: number;
  runs: Array<{ project: string; cost: number }>; hit: boolean; estSleepShare: number; thin?: boolean;
}
export interface LimitAnswer { verdict: 'yes' | 'partly' | 'no' | 'none' | 'unclear'; hits: number; counted: number; doubtful: number; worst: LimitWindow | null; twoProject: number; windows: LimitWindow[] }
export interface PromptCounts { owner: number; super: number; auto: number }
export interface ProjectRow {
  key: string; label: string; tokens: number; cost: number | null; prompts: PromptCounts | null;
  sleep: { tokens: number; cost: number }; estMemory: { tokens: number; cost: number };
  estSaved: { tokens: number; cost: number }; estNet: { tokens: number; cost: number };
}
export interface EcoRow { project: string; title: string; at: number; kind: 'eco' | 'fresh'; before: number; after: number | null; turns: number; estSaved: number; estSavedCost: number }
export interface EcoPlusRow {
  on: boolean; since: number | null; days: number; before: number | null; during: number | null;
  short: boolean; estShifted: number | null; estSavedCost: number | null;
}
export interface ToolWindow { id: string; kind: string; label: string; usedPercent: number; resetsAt: number | null; durationMins: number | null; estSleepPercent: number | null }
export interface ToolAccount { id: string; label: string; plan: string; fetchedAt: number | null; windows: ToolWindow[]; signedIn: boolean }
/** `id`: the stored tool id the server reports limits for (today `claude` and `codex`). */
export interface ToolLimits { id: string; name: string; accounts: ToolAccount[] }

/** Mirrors `src/lib/usage-super-effect.ts` `SuperEffect` (the server's shape). */
export type SuperVerdict = 'reduces' | 'increases' | 'same' | 'unknown' | 'noSuper';
export interface SuperStratum {
  mode: string | null; model: string; superSessions: number; plainSessions: number;
  superRatio: number | null; plainRatio: number | null; superMedian: number | null; plainMedian: number | null;
  diffPct: number | null; window: 'range' | 'before'; windowFrom: number; windowTo: number;
}
export interface SuperEffect {
  verdict: SuperVerdict; diffPct: number | null; measure: 'tokensPerOutput'; strata: SuperStratum[];
  overhead: { tokens: number; attributed: boolean }; totals: { super: number; plain: number };
  cacheShare: { super: number | null; plain: number | null }; costDiff: number | null;
  top: { mode: string | null; model: string } | null;
  missing: { strata: number; unlinkedSuccessors: number; plainShort: number; superShort: number; short: 'plain' | 'super' | 'ownOnly' | null };
}

export interface StatsWire {
  scanning: { done: number; total: number } | null;
  range: StatsRange;
  buckets: Array<{ start: number; end: number }>;
  hourly: boolean;
  tools: Array<{ id: string; name: string; counted: boolean; accounts: Array<{ id: string; label: string; plan: string }> }>;
  projects: string[];
  series: Record<string, { tokens: number[]; cost: number[] }>;
  totals: { tokens: number; input: number; cacheRead: number; cacheWrite: number; output: number; cost: number; cacheSavings: number; costParts: [number, number, number, number]; fastCost: number; hasFast: boolean };
  unpriced: string[];
  breakdown: { model: SpendRow[]; account: SpendRow[]; project: SpendRow[] };
  dc: {
    claudeTokens: number;
    chart: { work: number[]; memory: number[]; sleep: number[]; estSaved: number[] };
    sleep: { tokens: number; cost: number; runs: SleepRun[]; vaults: SpendRow[]; specialists: SleepSpecialist[]; configured: Record<string, { model?: string; effort?: string }>; firstRecord: string | null };
    estWeekShare: number | null;
    eco: { rows: EcoRow[]; estSaved: number; estSavedCost: number; turns: number; avgBefore: number; avgAfter: number };
    /** Optional: a server from before Eco Plus sends none. */
    ecoPlus?: EcoPlusRow | null;
    memory: { first: number; carried: number; starts: number; messages: number; inputShare: number };
    answer: LimitAnswer;
    projects: ProjectRow[];
    ecoFrom: number | null;
    ecoPartial: boolean;
    trend: { sleep: number[]; memory: number[]; saved: number[] };
    /** Absent from a server older than this card. */
    superEffect?: SuperEffect;
  };
  limits: ToolLimits[];
  notCounted: Array<{ id: string; name: string }>;
}

export const TOOL_COLOR: Record<string, string> = { claude: 'var(--chart-5)', codex: 'var(--chart-2)', openrouter: 'var(--chart-4)' };
