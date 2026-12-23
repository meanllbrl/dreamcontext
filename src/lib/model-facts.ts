/**
 * The ONE place the app writes down what a Claude model is, costs and is for.
 *
 * Every other list (the cost readout's prices, the context-window rule, the sleep model picker,
 * the composer's alias lists and one-line notes, the Super Agent guide's model table) either
 * derives from this file or is pinned to it by `tests/unit/model-facts.test.ts`. Changing a
 * number here fails that test until every mirror follows.
 *
 * A LEAF module: no disk, no process, no imports. The dashboard has its own tsconfig and keeps
 * mirrors; the test reads them.
 *
 * Prices: USD per million tokens, public API list prices, 5-minute cache-write rate.
 * Stated limit: Haiku 5.5's >100K-prompt price tier is not modelled (priced at the base tier).
 */

export const MODEL_FACTS_AS_OF = '2026-10-20';
export const MODEL_FACTS_SOURCE =
  'platform.claude.com/docs/en/about-claude/models/overview + /pricing';

export interface TokenPrice { in: number; out: number; cacheWrite: number; cacheRead: number }

export type ModelFamilyKey = 'opus' | 'sonnet' | 'haiku' | 'fable';
export type ModelEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ModelFact {
  family: ModelFamilyKey;
  /** The picker alias Claude Code resolves to the latest model of the family. */
  alias: ModelFamilyKey;
  id: string;
  label: string;
  /** 1 = fastest. */
  latencyRank: 1 | 2 | 3 | 4;
  latency: string;
  price: TokenPrice;
  defaultEffort: ModelEffort;
  contextWindow: number;
  /** One line: what this model is for. The composer's menu prints it under the row. */
  note: string;
  /** Offered by the sleep settings picker (Fable is a deliberate opt-out of the picker). */
  sleepOption: boolean;
}

/** Current generation, in the order the pickers list them. */
export const MODEL_FACTS: readonly ModelFact[] = Object.freeze([
  {
    family: 'opus', alias: 'opus', id: 'claude-opus-5-5', label: 'Opus 5.5',
    latencyRank: 3, latency: 'moderate',
    price: { in: 4, out: 20, cacheWrite: 5, cacheRead: 0.2 },
    defaultEffort: 'medium', contextWindow: 1_000_000,
    note: 'Long-running agentic coding and knowledge work.',
    sleepOption: true,
  },
  {
    family: 'sonnet', alias: 'sonnet', id: 'claude-sonnet-5-5', label: 'Sonnet 5.5',
    latencyRank: 2, latency: 'fast',
    price: { in: 2, out: 10, cacheWrite: 2.5, cacheRead: 0.1 },
    defaultEffort: 'high', contextWindow: 1_000_000,
    note: 'The best combination of speed and intelligence.',
    sleepOption: true,
  },
  {
    family: 'haiku', alias: 'haiku', id: 'claude-haiku-5-5', label: 'Haiku 5.5',
    latencyRank: 1, latency: 'fastest',
    price: { in: 0.1, out: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
    defaultEffort: 'medium', contextWindow: 1_000_000,
    note: 'High-volume, latency-sensitive work: classification, extraction, routing.',
    sleepOption: true,
  },
  {
    family: 'fable', alias: 'fable', id: 'claude-fable-5-2', label: 'Fable 5.2',
    latencyRank: 4, latency: 'slower',
    price: { in: 10, out: 50, cacheWrite: 12.5, cacheRead: 0.25 },
    defaultEffort: 'high', contextWindow: 1_000_000,
    note: 'Demanding reasoning and long-horizon agentic work.',
    sleepOption: false,
  },
]);

/** An older version the Claude CLI still serves: its exact id runs that version. */
export interface LegacyModelFact { family: ModelFamilyKey; id: string; label: string; efforts: readonly ModelEffort[] }

const ALL_EFFORTS: readonly ModelEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const NO_XHIGH: readonly ModelEffort[] = ['low', 'medium', 'high', 'max'];

/**
 * The picker's Legacy group, newest first in each family. Every id was run on Claude CLI 2.1.316
 * on 2026-11-01 and answered as itself (an invented id is refused). Efforts follow the provider
 * manifest in src/vendor/t3/apps/server/src/provider/model-manifest.json: Haiku 4.5 has none.
 */
export const LEGACY_MODEL_FACTS: readonly LegacyModelFact[] = Object.freeze([
  { family: 'opus', id: 'claude-opus-5', label: 'Opus 5', efforts: ALL_EFFORTS },
  { family: 'opus', id: 'claude-opus-4-8', label: 'Opus 4.8', efforts: ALL_EFFORTS },
  { family: 'opus', id: 'claude-opus-4-7', label: 'Opus 4.7', efforts: ALL_EFFORTS },
  { family: 'opus', id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: NO_XHIGH },
  { family: 'opus', id: 'claude-opus-4-5', label: 'Opus 4.5', efforts: NO_XHIGH },
  { family: 'sonnet', id: 'claude-sonnet-5', label: 'Sonnet 5', efforts: ALL_EFFORTS },
  { family: 'sonnet', id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', efforts: NO_XHIGH },
  { family: 'sonnet', id: 'claude-sonnet-4-5', label: 'Sonnet 4.5', efforts: NO_XHIGH },
  { family: 'haiku', id: 'claude-haiku-4-5', label: 'Haiku 4.5', efforts: [] },
]);

export const MODEL_ALIASES: readonly ModelFamilyKey[] = MODEL_FACTS.map((m) => m.alias);

/**
 * The model and effort a Super Agent session opens on when the owner has not picked one (owner,
 * 2026-10-21: its decisions matter). Its children and the notch Assistant keep their own
 * defaults. The server's `agent-ui.json` defaults read this; the dashboard mirrors it in
 * `dashboard/src/lib/agentSettings.ts` (pinned by `tests/unit/agent-settings.test.ts`).
 */
export const SUPER_AGENT_DEFAULT: Readonly<{ model: ModelFamilyKey; effort: ModelEffort }> =
  Object.freeze({ model: 'opus', effort: 'high' });

/**
 * The effort a Super Agent child opens on when the delegate names none (owner, 2026-10-22: xhigh
 * is for the few jobs that earn it). Without this the child inherits the owner's own global
 * setting, often xhigh. By mode: a Plan child reasons at `high`; a Develop child builds a
 * reviewed plan at `medium` (owner, 2026-10-24: measured, xhigh and high bought no fewer review
 * FAILs, the judges are pinned to high on their own); a basic one at `medium`. `high` for a
 * security, money or data-migration develop, and `xhigh` (a critical plan) or `max`, are only
 * ever an explicit `--effort`.
 */
export const CHILD_DEFAULT_EFFORT: Readonly<Record<'basic' | 'plan' | 'develop', ModelEffort>> =
  Object.freeze({ basic: 'medium', plan: 'high', develop: 'medium' });

export function childDefaultEffort(mode: string): ModelEffort {
  return CHILD_DEFAULT_EFFORT[mode as keyof typeof CHILD_DEFAULT_EFFORT] ?? 'medium';
}

// ─── C10 (plan iyilesme-360 D19): a Super child's model and effort from the job's facts ──────────

const POLICY_EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const POLICY_RISKS = ['security', 'money', 'migration', 'contract'] as const;
export type PolicyRisk = typeof POLICY_RISKS[number];
const TR_FOLD: Record<string, string> = { ı: 'i', ç: 'c', ş: 's', ğ: 'g', ü: 'u', ö: 'o', İ: 'i' };
export const foldTr = (s: string): string => s.toLocaleLowerCase('tr').replace(/[ıçşğüöİ]/g, (c) => TR_FOLD[c] ?? c);
/** His words name Fable. */
export const FABLE_WORD_RE = /(?<![a-z0-9])fable(?![a-z0-9])/;
/** His words ask for a higher effort. */
/** His words ask for a higher effort: "derin düşün", "en yüksek", `xhigh`, or high/max/yüksek said of the
 *  effort with any Turkish suffix or punctuation between ("max eforla", "effort'u high", "efor: high",
 *  "yüksek efor ver"), never "high priority" or "max 3 dosya". Folded text. */
export const EFFORT_WORD_RE = /(?<![a-z0-9])(?:derin dusun\w*|en yuksek|xhigh|(?:high|max|yuksek)[\s:=]+(?:effort|efor)\w*|(?:effort|efor)[\w'’]*[\s:=]+(?:high|max|yuksek))(?![a-z0-9])/;
/**
 * The part of his message that asks for a higher effort or names Fable, as he wrote it (one
 * sentence-sized window, at most 160 chars), or '' when it says neither. A message's 300-char gist
 * cuts the ask off when it comes late; the grant rests on this window instead.
 */
export function askedWords(full: string): string {
  const folded = foldTr(full);
  const m = EFFORT_WORD_RE.exec(folded) ?? FABLE_WORD_RE.exec(folded);
  if (!m) return '';
  const from = Math.max(0, m.index - 60);
  return full.slice(from, from + 160).replace(/\s+/g, ' ').trim();
}
/** Do these words ask for more effort or depth, in any of its plain wordings (the pattern above plus "tam güç", "sonuna kadar", "maksimum")? */
export function asksForEffort(words: string): boolean {
  const f = foldTr(words);
  return EFFORT_WORD_RE.test(f) || /(?<![a-z0-9])(?:tam guc\w*|sonuna kadar|maksimum|full guc\w*)(?![a-z0-9])/.test(f);
}
/** Does `quote` (his words as the Super repeats them) occur in `text`, case, Turkish letters and spacing folded. */
export function quoteWithin(quote: string, text: string): boolean {
  const q = foldTr(quote).replace(/\s+/g, ' ').trim();
  return q.length >= 3 && foldTr(text).replace(/\s+/g, ' ').includes(q);
}
export const MODEL_REQUIRED_LINE = 'name the model from the table: `--model sonnet` for a small fix, merge, build or chore; `--model opus` for multi-file develop, a bug, analysis, security, money, migration or plans';

export type PolicyAllowedBy = 'flags' | 'risk' | 'full' | 'words';
/** `prior`: the mode and effort the child already runs, as the server's record holds them, and what
 *  allowed that effort. A later change in the same mode that does not raise the effort keeps it. */
export interface PolicyIn { tool?: string; mode: string; model?: string; effort?: string; risk?: PolicyRisk; full?: boolean; /** `--owner-words`, checked as his: asks for the effort whatever its wording */ ownerAsked?: boolean; prior?: { mode: string; effort?: string; allowedBy?: PolicyAllowedBy } }
export type PolicyVerdict =
  | { ok: true; model: string; effort: string; risk?: PolicyRisk; allowedBy: PolicyAllowedBy; effortLowered?: true; skipped?: true }
  | { ok: false; error: 'model_required' | 'model_refused' | 'effort_refused'; message: string };

/**
 * C10: may a Super child run with these settings? `words` are HIS words only (the job's origin and
 * grants, plus his current turn's message on update/resume: S1). A Claude child needs a model; a
 * Fable model needs his word; an effort above the mode's default needs `--risk`, `--full` or his
 * word, or `prior` (the same mode at an effort at least this high). `lowerOnModeSwitch` (a mode change): an unallowed effort is lowered to the
 * default and said, not refused. `modelKept`: an existing child with no recorded model keeps its
 * tab's. Codex and Antigravity keep their own defaults. Pure.
 */
export function childPolicy(s: PolicyIn, words: readonly string[], opts: { lowerOnModeSwitch?: boolean; modelKept?: boolean } = {}): PolicyVerdict {
  // `tool` is set only for a child on a tool other than Claude (its record's `tool`, super/jobs.ts
  // `childToolOf`): that tool keeps its own defaults.
  if (s.tool) return { ok: true, model: s.model ?? '', effort: s.effort ?? '', allowedBy: 'flags', skipped: true };
  const model = (s.model ?? '').trim();
  // A running or parked child whose model the record never learned keeps the one its tab runs (update, resume).
  if (!model && !opts.modelKept) return { ok: false, error: 'model_required', message: MODEL_REQUIRED_LINE };
  const said = words.map(foldTr);
  if (/fable/i.test(model) && !said.some((w) => FABLE_WORD_RE.test(w))) {
    return { ok: false, error: 'model_refused', message: 'Fable runs only when his own words name it: use `--model opus` (architecture or a unit that failed once on Opus: ask him)' };
  }
  const def = childDefaultEffort(s.mode);
  const effort = s.effort && POLICY_EFFORTS.includes(s.effort) ? s.effort : def;
  const above = POLICY_EFFORTS.indexOf(effort) > POLICY_EFFORTS.indexOf(def);
  const risk = s.risk && (POLICY_RISKS as readonly string[]).includes(s.risk) ? s.risk : undefined;
  if (!above) return { ok: true, model, effort, ...(risk ? { risk } : {}), allowedBy: 'flags' };
  // What allowed the effort the child already runs still allows it: only a raise, or another mode, is checked again.
  const prior = s.prior && s.prior.mode === s.mode && s.prior.effort ? POLICY_EFFORTS.indexOf(s.prior.effort) : -1;
  if (prior >= 0 && POLICY_EFFORTS.indexOf(effort) <= prior) return { ok: true, model, effort, ...(risk ? { risk } : {}), allowedBy: s.prior?.allowedBy ?? 'flags' };
  if (risk) return { ok: true, model, effort, risk, allowedBy: 'risk' };
  if (s.full) return { ok: true, model, effort, allowedBy: 'full' };
  if (s.ownerAsked || said.some((w) => EFFORT_WORD_RE.test(w))) return { ok: true, model, effort, allowedBy: 'words' };
  if (opts.lowerOnModeSwitch) return { ok: true, model, effort: def, allowedBy: 'flags', effortLowered: true };
  return { ok: false, error: 'effort_refused', message: `\`--effort ${effort}\` is above ${s.mode}'s \`${def}\`: give \`--risk security|money|migration|contract\`, \`--full\`, \`--owner-words "<his exact words asking for it>"\` (checked against his message), or drop it` };
}

export function factForFamily(family: string): ModelFact | undefined {
  return MODEL_FACTS.find((m) => m.family === family);
}

/** Older ids Claude Code still serves, each priced at its OWN rate. Ordered: first match wins,
 *  and the list is tried BEFORE the family rule so `claude-opus-5` never reads as Opus 5.5.
 *  `mythos` (any id not listed) is the current Fable row. A dotted Fable 5.x (5.1, 5.2) prices as
 *  the current Fable row; only the bare `claude-fable-5` keeps its own rate. */
export interface LegacyModelPrice { pattern: RegExp; price: TokenPrice }

const FABLE = factForFamily('fable') as ModelFact;

export const LEGACY_MODEL_PRICES: readonly LegacyModelPrice[] = Object.freeze([
  { pattern: /fable-5(?!-\d)|mythos-5(?!-\d)/, price: { in: 10, out: 50, cacheWrite: 12.5, cacheRead: 1 } },
  { pattern: /mythos/, price: FABLE.price },
  { pattern: /opus-5(?!-\d{1,2}\b)/, price: { in: 5, out: 25, cacheWrite: 6.25, cacheRead: 0.5 } },
  { pattern: /opus-4-[5-8]/, price: { in: 5, out: 25, cacheWrite: 6.25, cacheRead: 0.5 } },
  { pattern: /opus-4-[01]\b|opus-4-\d{8}|3-opus/, price: { in: 15, out: 75, cacheWrite: 18.75, cacheRead: 1.5 } },
  { pattern: /sonnet-5(?!-\d{1,2}\b)/, price: { in: 2, out: 10, cacheWrite: 2.5, cacheRead: 0.2 } },
  { pattern: /sonnet-4|3-[57]-sonnet/, price: { in: 3, out: 15, cacheWrite: 3.75, cacheRead: 0.3 } },
  { pattern: /haiku-4|haiku-3|3-haiku/, price: { in: 1, out: 5, cacheWrite: 1.25, cacheRead: 0.1 } },
]);

/** USD/MTok for any model id or alias. Legacy rows first, then the current family, then the
 *  current Opus (an unknown id is far more likely a NEW model than a retired one). */
export function priceForModelId(model: string): TokenPrice {
  const s = (model ?? '').toLowerCase();
  for (const row of LEGACY_MODEL_PRICES) if (row.pattern.test(s)) return row.price;
  const current = MODEL_FACTS.find((m) => s.includes(m.family) || s === m.id);
  return (current ?? (factForFamily('opus') as ModelFact)).price;
}

/** Ids whose context window is 200K rather than 1M: the Haiku 4.x/3 line, and the Opus/Sonnet
 *  generations before 4.6. Current Haiku 5.5 is 1M. MIRRORED in
 *  dashboard/src/lib/agentComposer.ts (pinned by model-facts.test.ts). */
export const SMALL_WINDOW_MODEL =
  /haiku-4|haiku-3|3-haiku|3-opus|3-[57]-sonnet|opus-4-[01]\b|opus-4-5\b|sonnet-4-[05]\b|-4-\d{8}/;

/**
 * A Claude model's context window, in tokens. 1M is the DEFAULT and 200K the exception: every
 * model Claude Code offers today has a 1M window, and an unrecognised Claude id is far more likely
 * to be a NEW model than a retired one.
 *
 * The `[1m]` marker is honoured but is not the only signal: a transcript's `message.model` is
 * always the bare id (`claude-opus-5`) even when the session runs the `[1m]` variant. The observed
 * footprint can only ever promote: a session cannot be at 130% of its window, so exceeding 200K IS
 * evidence of the larger one.
 *
 * Claude only. Any other tool's window is `contextWindowOf` (context-window.ts). MIRRORED as
 * `contextLimitFor` in dashboard/src/lib/agentComposer.ts.
 */
export function claudeWindow(usedTokens: number, modelId: string): number {
  if (usedTokens > 200_000) return 1_000_000;
  const id = modelId.toLowerCase();
  if (id.includes('1m')) return 1_000_000;
  return SMALL_WINDOW_MODEL.test(id) ? 200_000 : 1_000_000;
}

/** Sleep ids older builds wrote into `.config.json` and `sleep config set`: still accepted
 *  (an existence contract: a brain configured with `claude-opus-5` must keep working). */
export const LEGACY_SLEEP_MODEL_IDS = ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5'] as const;

/** What the sleep picker offers: the current ids of the families with `sleepOption`. */
export const SLEEP_MODEL_PICKER_IDS: readonly string[] =
  MODEL_FACTS.filter((m) => m.sleepOption).map((m) => m.id);

/** Every sleep model value accepted without `--allow-unknown`. */
export const KNOWN_SLEEP_MODEL_VALUES: readonly string[] = Object.freeze([
  ...MODEL_FACTS.map((m) => m.id),
  ...LEGACY_SLEEP_MODEL_IDS,
  ...MODEL_ALIASES,
]);

export const GPT_PRICES_AS_OF = '2026-11-01';

// ─── Every tool's models, by family (plan model-bilgisi D1, C1) ─────────────────────────────────

/** The four rows of work every reader uses (D2): what a job does, not how big it is. */
export type WorkRow = 'find' | 'write' | 'code' | 'plan';
export const WORK_ROWS: readonly WorkRow[] = ['find', 'write', 'code', 'plan'];
/** strong = proven for that work; ok = does it, not proven (or no source says more); weak = never for it. */
export type Strength = 'strong' | 'ok' | 'weak';
export type FactTool = 'claude' | 'codex' | 'antigravity';

export interface ToolModelFact {
  tool: FactTool;
  family: string;
  /** Matches every id (any version, any effort suffix) of the family. */
  match: RegExp;
  strength: Readonly<Record<WorkRow, Strength>>;
  /** 1 = fastest, on one scale across tools; null = no source says. */
  speedRank: number | null;
  /** USD per million tokens; null = unknown (counts as the dearest). */
  price: { in: number; out: number } | null;
  contextWindow: number | null;
  /** Never a table cell (Fable: only his word runs it). */
  cell: boolean;
  source: string;
  asOf: string;
}

const CODEX_SOURCE = 'Codex 0.177.4 model cache (~/.codex/models_cache.json, OpenAI\'s own descriptions) + OpenAI list prices';
const CODEX_AS_OF = '2026-12-20';
const GEMINI_SOURCE = 'Antigravity runtime 1.4.1 catalog (names only); no public Google page for Helium or Hydrogen found 2026-12-20, so every strength is ok';

const claudeRow = (family: ModelFamilyKey, strength: Record<WorkRow, Strength>): ToolModelFact => {
  const f = factForFamily(family) as ModelFact;
  return {
    tool: 'claude', family, match: new RegExp(`(?<![a-z])${family}(?![a-z])`), strength, speedRank: f.latencyRank,
    price: { in: f.price.in, out: f.price.out }, contextWindow: f.contextWindow, cell: family !== 'fable',
    source: `${MODEL_FACTS_SOURCE}; strengths = the Super's model policy (owner)`, asOf: MODEL_FACTS_AS_OF,
  };
};
const S = (find: Strength, write: Strength, code: Strength, plan: Strength): Record<WorkRow, Strength> => ({ find, write, code, plan });

/**
 * One row per model family per tool. Claude's strengths ARE today's policy (haiku finds, sonnet
 * writes, opus codes and plans; Fable only on his word), so the Claude column the picker derives is
 * exactly the briefing's old rows. A strength no dated source supports is `ok`, never `strong`.
 * Order inside a tool breaks a tie between equal cells (first wins).
 */
export const TOOL_MODEL_FACTS: readonly ToolModelFact[] = Object.freeze([
  claudeRow('haiku', S('strong', 'weak', 'weak', 'weak')),
  claudeRow('sonnet', S('strong', 'strong', 'ok', 'ok')),
  claudeRow('opus', S('strong', 'strong', 'strong', 'strong')),
  claudeRow('fable', S('strong', 'strong', 'strong', 'strong')),
  // "Fast and affordable model for easier tasks."
  { tool: 'codex', family: 'luna', match: /(?<![a-z])luna(?![a-z])/, strength: S('ok', 'weak', 'weak', 'weak'), speedRank: 1, price: { in: 0.2, out: 1.2 }, contextWindow: 272_000, cell: true, source: CODEX_SOURCE, asOf: CODEX_AS_OF },
  // "Efficient model that excels at visual understanding and computer use."
  { tool: 'codex', family: 'terra', match: /(?<![a-z])terra(?![a-z])/, strength: S('ok', 'ok', 'ok', 'ok'), speedRank: 2, price: { in: 2, out: 12 }, contextWindow: 500_000, cell: true, source: CODEX_SOURCE, asOf: CODEX_AS_OF },
  // "Fast, go-to model for coding and everyday work."
  { tool: 'codex', family: 'sol', match: /(?<![a-z])sol(?![a-z])/, strength: S('strong', 'strong', 'strong', 'ok'), speedRank: 2, price: { in: 5, out: 30 }, contextWindow: 500_000, cell: true, source: CODEX_SOURCE, asOf: CODEX_AS_OF },
  // "Our most capable and intuitive model." No list price published to us: null (the dearest).
  { tool: 'codex', family: 'astra', match: /(?<![a-z])astra(?![a-z])/, strength: S('strong', 'strong', 'strong', 'strong'), speedRank: 3, price: null, contextWindow: 272_000, cell: true, source: CODEX_SOURCE, asOf: CODEX_AS_OF },
  // Helium first: the runtime's default model on every account seen (the tie-break).
  { tool: 'antigravity', family: 'helium', match: /^gemini-(?:[\d.]+-)?helium(?![a-z])/, strength: S('ok', 'ok', 'ok', 'ok'), speedRank: null, price: null, contextWindow: null, cell: true, source: GEMINI_SOURCE, asOf: CODEX_AS_OF },
  { tool: 'antigravity', family: 'hydrogen', match: /^gemini-(?:[\d.]+-)?hydrogen(?![a-z])/, strength: S('ok', 'ok', 'ok', 'ok'), speedRank: null, price: null, contextWindow: null, cell: true, source: GEMINI_SOURCE, asOf: CODEX_AS_OF },
]);

/** The family row a model id of `tool` belongs to, or undefined (not in the table). */
export function toolModelFact(tool: string, id: string): ToolModelFact | undefined {
  const v = (id ?? '').trim().toLowerCase();
  if (!v) return undefined;
  return TOOL_MODEL_FACTS.find((f) => f.tool === tool && f.match.test(v));
}

/**
 * OpenAI's list prices, USD per million tokens, for the COST ESTIMATE of a headless Codex run.
 * Not a model fact the app promises: a ChatGPT login pays by its plan, never by the token, and
 * OpenAI's list moves. A model with no row of its own is priced at its tier's row (`gpt-6-luna` as
 * Luna); a name with no known tier has no estimate (null), never a guess. Derived from the codex
 * rows above (astra has no price, so no tier).
 */
export const GPT_TIER_PRICES: Readonly<Record<'sol' | 'terra' | 'luna', { in: number; out: number }>> = Object.freeze(
  Object.fromEntries(TOOL_MODEL_FACTS.filter((f) => f.tool === 'codex' && f.price).map((f) => [f.family, f.price])) as Record<'sol' | 'terra' | 'luna', { in: number; out: number }>,
);

export function estimateGptCostUsd(model: string, usage: { input?: number; cached?: number; output?: number }): number | null {
  const tier = /\b(sol|terra|luna)\b/i.exec(model.replace(/[-_.]/g, ' '))?.[1]?.toLowerCase() as keyof typeof GPT_TIER_PRICES | undefined;
  if (!tier) return null;
  const price = GPT_TIER_PRICES[tier];
  // Cached input bills lower; with no published rate for every tier it counts at the input rate,
  // so the estimate errs high.
  return ((usage.input ?? 0) * price.in + (usage.output ?? 0) * price.out) / 1_000_000;
}
