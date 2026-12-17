/**
 * Snapshot token budget — the demotion ladder.
 *
 * The SessionStart snapshot grows linearly with project age (decisions, tasks,
 * features, knowledge). Past the harness's hook-output limit a hook's ENTIRE
 * output gets persisted to a file with only a ~2KB blind preview injected —
 * the worst possible cut: positional, uncurated, and it silently drops
 * warnings and the whole knowledge index. (Measured live on this repo at
 * 79.2KB / ~20K tokens.) lib/hook-delivery.ts cuts what is left after this
 * ladder into pieces under that limit.
 *
 * This module enforces a token budget the right way: sections DEMOTE through
 * progressively cheaper curated renders — full body → summaries → one-line
 * references — and never below "referenced by path + recallable". Nothing is
 * ever raw-truncated.
 *
 * ── The two tiers ──────────────────────────────────────────────────────────
 * `neverEvict` is for content that is BINDING no matter the pressure: the H1,
 * the linked-repo paths, an active task-format override, contextual reminders.
 * It is deliberately NOT a dumping ground for "big things nobody wrote a rung
 * for" — that is how the tier grew to ~37KB and made
 * the ladder unwinnable by construction. Inventory sections (core-file index,
 * releases, connected projects, bookmarks) carry ladders instead, because
 * every rung of theirs still names each item by path.
 *
 * ── Demotion order is independent of render order ──────────────────────────
 * Sections render in array order (that is the document's reading order), but
 * they DEMOTE in `demotionRank` order, cheapest loss first. Without that split
 * a section's position in the document would decide how early it gets gutted —
 * identity renders near the top, so it would be stripped before warm knowledge.
 * A section with no rank falls back to its array index, which is exactly the
 * pre-rank behaviour.
 *
 * ── Byte-aware rungs ───────────────────────────────────────────────────────
 * Rungs cap BYTES, not item counts: a 130-decision brain and a 20-decision
 * brain must land in the same envelope. Rungs may be lazy thunks so that an
 * under-budget snapshot — the common case, and a SessionStart hot path —
 * renders zero of them. Each rung is resolved at most once per run.
 *
 * ── Floors ─────────────────────────────────────────────────────────────────
 * A section may set a `maxDemotionLevel` floor when a deeper rung would
 * technically fit but would strip the very content the section exists to carry
 * (see Lab). Cheaper sections absorb the pressure instead; if none can, the
 * snapshot stays honestly over budget rather than blinding the agent.
 *
 * ── Two bands, two signals ─────────────────────────────────────────────────
 * Over the token budget but still under what the hooks can carry, the snapshot
 * is complete and lands inline: the loud `_Budget note:` footer says the ladder
 * is exhausted and makes NO claim about being cut. Only past that does the
 * caller prepend `renderOverBudgetBanner()`, at the top of the first part,
 * because only there does the agent actually lose the tail.
 *
 * Everything demoted stays reachable: the file paths are still printed, the
 * docs are still in the recall corpus, and the UserPromptSubmit recall hook
 * re-surfaces them on the exact prompt where they matter.
 */

/**
 * One ladder rung. A thunk defers the render so an under-budget snapshot never
 * pays for rungs it will not use; the result is memoized per (section, level).
 */
export type BudgetRung = string | (() => string);

export interface BudgetSection {
  id: string;
  /** Full render. Used verbatim when the snapshot fits the budget. */
  text: string;
  /**
   * Progressively cheaper renders (level 1, level 2, …). Each must be a
   * complete replacement for `text` — a curated summary, never a slice.
   * A rung may be a thunk; it is resolved lazily and at most once.
   */
  demotions?: BudgetRung[];
  /**
   * Deepest ladder rung this section may be taken to (1-based). Defaults to
   * `demotions.length` — i.e. the whole ladder is fair game.
   *
   * A floor is for a section whose remaining CONTENT is the point, not its
   * size: Lab must always name the metrics it tracks and their latest values,
   * because a bare "N insight(s)" line leaves the agent unable to tell that a
   * metric question is already answered in the brain — and it then goes and
   * fetches the number from outside (SKILL.md Operational Rule 13). Cheaper
   * sections absorb the pressure instead; if none can, the snapshot stays
   * honestly over budget rather than blinding the agent to save ~1KB.
   */
  maxDemotionLevel?: number;
  /** Identity/warning tier — never demoted regardless of budget pressure. */
  neverEvict?: boolean;
  /**
   * The render a section falls to when the ladder is exhausted AND the snapshot would still not
   * arrive whole (`applyBudget`'s `deliveryChars`), the last such section first. Allowed on a never-evict section: past that
   * point the choice is no longer "full or pointer" but "pointer or a tail cut off unseen", and a
   * pointer that names the command reaching the content beats losing everything after it.
   * The soul and the active person never get one: a constitution renders verbatim or not at all.
   */
  lastResort?: BudgetRung;
  /**
   * Demotion priority — LOWER demotes first. Defaults to the section's array
   * index, so a section that sets nothing behaves exactly as it did before
   * ranks existed. Order sections cheapest-loss first, NOT in reading order.
   */
  demotionRank?: number;
}

/** Deepest rung the ladder may take a section to (floor-aware). */
function deepestLevel(s: BudgetSection): number {
  const available = s.demotions?.length ?? 0;
  return s.maxDemotionLevel === undefined ? available : Math.min(available, Math.max(0, s.maxDemotionLevel));
}

/** ~4 chars per token for mixed EN/markdown — same estimate `snapshot --tokens` uses. */
export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4);
}

/**
 * THE harness limit, and the one place it lives. Measured 2026-11-01 on Claude Code 2.1.316 with
 * real headless turns (`node scripts/verify/hook-limit.mjs` measures it again; 2.1.216 was 20,000,
 * so a new Claude Code can move it):
 *   - one hook's output past exactly 10,000 CHARS (not bytes: 9,990 Turkish chars land whole;
 *     10,000 lands, 10,001 does not) becomes a file and a ~2,000-char preview nobody reads;
 *   - the same on SessionStart, UserPromptSubmit and SubagentStart, plain stdout and JSON
 *     additionalContext alike;
 *   - it is per HOOK, not per event: six hooks of 9,900 chars on one SessionStart all landed whole;
 *   - several hooks on one event reach the model in the order they FINISH.
 */
export const HARNESS_PERSIST_CHAR_LIMIT = 10_000;
export const HARNESS_PREVIEW_CHARS = 2_000;

/** What one of our hooks may print: under the limit, by more than a trailing newline. */
export const HOOK_OUTPUT_MAX_CHARS = 9_800;

/** SessionStart hooks that carry the snapshot (lib/hook-delivery.ts, HOOK_SPECS). */
export const SESSION_START_PARTS = 3;

/** The snapshot the part hooks can carry, with room for uneven cuts and each part's frame. */
export const SNAPSHOT_DELIVERY_CHAR_LIMIT = SESSION_START_PARTS * (HOOK_OUTPUT_MAX_CHARS - 300);

/** The snapshot in a project whose settings predate the part hooks: one hook, under the limit. */
export const SINGLE_HOOK_BUDGET_TOKENS = 2_300;

export const DEFAULT_SNAPSHOT_BUDGET_TOKENS = 4_500;

/**
 * The SubagentStart briefing's ladder budget. Every sub-agent pays for the
 * briefing before its first tool call, and a briefing past the harness limit
 * reaches the agent as a 2,000-char positional preview, so the feature list and
 * knowledge index it is told to check first were never seen. 2,200 tokens is
 * 8,800 chars at `estimateTokens`, which leaves room for the budget note
 * `applyBudget` appends AFTER deciding fit, under the hard total below.
 */
export const SUBAGENT_BRIEFING_BUDGET_TOKENS = 2_200;

/** Hard cap on the briefing, budget note included, with room for the hook's own brain-path line. */
export const SUBAGENT_BRIEFING_MAX_CHARS = HOOK_OUTPUT_MAX_CHARS - 300;

/** Codex has no such per-hook limit: its briefing keeps these (lib/t3-bridge/context.ts splits). */
export const CODEX_SUBAGENT_BRIEFING_BUDGET_TOKENS = 2_900;
export const CODEX_SUBAGENT_BRIEFING_MAX_CHARS = 12_000;

/**
 * What the session-start hook prints beside the snapshot (the sleep line, an Eco handoff banner,
 * a team-merge note, the brain-path line) rides the same parts, so the snapshot aims under the
 * carrier by this much.
 */
export const HOOK_EXTRAS_RESERVE_CHARS = 2_500;

/**
 * The size a snapshot must get under to arrive whole, for every tool. A Codex or Antigravity chat
 * has no per-hook limit (the bridge splits Codex's entries and puts Antigravity's in the message),
 * but it gets the SAME snapshot Claude's parts carry: one brain, one text, whichever tool opens it.
 * `singleHook`: a Claude project whose settings predate the part hooks, one hook carries it all.
 */
export function snapshotFitChars(singleHook = false): number {
  return singleHook ? HOOK_OUTPUT_MAX_CHARS - 1_500 : SNAPSHOT_DELIVERY_CHAR_LIMIT - HOOK_EXTRAS_RESERVE_CHARS;
}

/**
 * Resolve the active budget from DREAMCONTEXT_SNAPSHOT_BUDGET:
 *   unset       → DEFAULT_SNAPSHOT_BUDGET_TOKENS
 *   "0" / "off" → null (budget disabled, legacy unbounded behaviour)
 *   "<n>"       → n tokens (clamped to a 2000 floor so the never-evict tier
 *                 plus headers always fit)
 */
export function resolveBudget(env: string | undefined): number | null {
  if (env === undefined || env.trim() === '') return DEFAULT_SNAPSHOT_BUDGET_TOKENS;
  const v = env.trim().toLowerCase();
  if (v === '0' || v === 'off' || v === 'false') return null;
  const n = Number.parseInt(v, 10);
  if (Number.isNaN(n)) return DEFAULT_SNAPSHOT_BUDGET_TOKENS;
  return Math.max(2000, n);
}

/**
 * Per-tool ceiling on the SessionStart snapshot (Track T W3). Claude has none: its budget is
 * exactly {@link resolveBudget}. A bridge tool (Codex) is never unbounded — `off` or a number above
 * the ceiling still caps at it — because its context arrives as app context the model re-reads
 * after every compaction. Codex truncates each app-context ENTRY at 4,000 bytes, not the sum, so
 * this ceiling does not make the snapshot fit one entry: the bridge splits it (fitCodexContext).
 */
export const TOOL_SNAPSHOT_CEILING_TOKENS: Readonly<Record<string, number>> = { codex: DEFAULT_SNAPSHOT_BUDGET_TOKENS };

export function resolveBudgetForTool(env: string | undefined, tool: string | undefined): number | null {
  const base = resolveBudget(env);
  const ceiling = tool ? TOOL_SNAPSHOT_CEILING_TOKENS[tool] : undefined;
  if (ceiling === undefined) return base;
  return base === null ? ceiling : Math.min(base, ceiling);
}

/**
 * Resolve the sub-agent briefing budget from DREAMCONTEXT_SNAPSHOT_BUDGET.
 *
 * The one escape hatch is shared: `0` / `off` / `false` lifts BOTH budgets, so
 * debugging an unbounded render needs a single switch. A NUMBER is ignored
 * here: it is calibrated for the SessionStart snapshot (4,500-token default),
 * and reusing it would silently resize every sub-agent's briefing.
 */
/**
 * Per hook format (`hook … --format <tool>`) sub-agent briefing budget, the same table shape as
 * {@link TOOL_SNAPSHOT_CEILING_TOKENS}: a format not listed (Claude's, Antigravity's) gets
 * {@link SUBAGENT_BRIEFING_BUDGET_TOKENS}.
 */
export const TOOL_SUBAGENT_BRIEFING_BUDGET_TOKENS: Readonly<Record<string, number>> = { codex: CODEX_SUBAGENT_BRIEFING_BUDGET_TOKENS };

export function resolveSubagentBriefingBudget(env: string | undefined, tool?: string): number | null {
  if (env !== undefined) {
    const v = env.trim().toLowerCase();
    if (v === '0' || v === 'off' || v === 'false') return null;
  }
  return tool && Object.hasOwn(TOOL_SUBAGENT_BRIEFING_BUDGET_TOKENS, tool) ? TOOL_SUBAGENT_BRIEFING_BUDGET_TOKENS[tool]! : SUBAGENT_BRIEFING_BUDGET_TOKENS;
}

/**
 * Wording of the budget note, for a caller that is not the SessionStart
 * snapshot. Every field defaults to the snapshot's own text, so a call without
 * options renders byte-identically to before these options existed.
 */
export interface BudgetFooterOptions {
  /** What the note calls the document ("snapshot" by default). */
  subject?: string;
  /** Replaces the "every demoted item keeps its file path above" sentence. */
  recoveryNote?: string;
  /** Replaces the exhausted note's FIX advice. */
  fixHint?: string;
}

export interface BudgetResult {
  text: string;
  /** Sections that were demoted, with the level applied (1-based). Array order. */
  demoted: Array<{ id: string; level: number }>;
  /** Token estimate of `text` INCLUDING the Budget-note footer. */
  estimatedTokens: number;
  /**
   * Whether the ladder failed to fit. Decided on the PRE-footer text: the
   * footer is a consequence of the verdict, so letting its ~350 chars flip the
   * verdict at the boundary would make the choice of footer circular.
   */
  overBudget: boolean;
  /** Total chars of the never-evict tier — the floor no ladder can lower. */
  neverEvictChars: number;
  /** Demoted sections sitting at their deepest allowed rung (array order). */
  flooredSectionIds: string[];
  /** Sections taken to their {@link BudgetSection.lastResort} render so the snapshot arrives whole (array order). */
  lastResortIds: string[];
  /**
   * Only with `overrides`: the text the ladder decided on, before the overrides replaced their
   * sections (with the same footer). `text` is this with each overridden section swapped.
   */
  fullText?: string;
  /**
   * Every section as it was delivered, in render order: its id, its tokens ({@link estimateTokens}
   * of the text it rendered as, an override included) and the ladder level it ended on (0 = full,
   * -1 = its last-resort pointer).
   * An emptied section is listed with 0 tokens. What the app's "What the agent reads" draws.
   */
  sections?: BudgetSectionMeasure[];
}

/** One section of a rendered budget (see {@link BudgetResult.sections}). */
export interface BudgetSectionMeasure { id: string; tokens: number; level: number }

/** Room the budget note takes after the delivery fit decides; the fit aims under the limit by this much. */
const FOOTER_RESERVE_CHARS = 900;

/**
 * Apply the budget. Sections are demoted in WAVES: first every demotable
 * section gets its level-1 render, then level-2, and so on. Within a wave the
 * ladder walks sections by `demotionRank` (cheapest loss first), NOT by the
 * order they render in. After each single demotion the total is re-checked so
 * the ladder stops at the first fitting state.
 *
 * If the snapshot still exceeds the budget after every ladder rung, it is
 * returned as-is (overBudget: true) — this module never raw-truncates.
 */
export function applyBudget(
  sections: BudgetSection[],
  budgetTokens: number | null,
  footer: BudgetFooterOptions = {},
  delivery: {
    deliveryChars?: number;
    /**
     * Sections replaced AFTER the ladder decided (snapshot profile `child`, plan baslangic-baglami
     * C4): every decision (levels, last resorts, verdict, footer) is the full set's, then each
     * named section present in `sections` renders as its override, even one the ladder emptied.
     * The freed room is not refilled.
     */
    overrides?: ReadonlyMap<string, string>;
  } = {},
): BudgetResult {
  const overrides = delivery.overrides && delivery.overrides.size > 0 ? delivery.overrides : null;
  const finish = (r: BudgetResult, body: string, footerText: string): BudgetResult => {
    const measured = sections.map((s) => {
      const t = overrides?.get(s.id) ?? sectionText(s);
      return { id: s.id, tokens: t.trim() === '' ? 0 : estimateTokens(t), level: lastResort.has(s.id) ? -1 : levels.get(s.id) ?? 0 };
    });
    if (!overrides) return { ...r, sections: measured };
    return { ...r, fullText: body + footerText, text: renderOverridden() + footerText, sections: measured };
  };
  // Resolved rungs, keyed by `${id}:${level}`. Keying by id alone would serve
  // rung 1's text for every deeper rung and silently freeze the ladder.
  const rungCache = new Map<string, string>();
  const rungText = (s: BudgetSection, level: number): string => {
    const key = `${s.id}:${level}`;
    const cached = rungCache.get(key);
    if (cached !== undefined) return cached;
    const rung = s.demotions![level - 1];
    const resolved = typeof rung === 'function' ? rung() : rung;
    rungCache.set(key, resolved);
    return resolved;
  };

  const render = (levels: Map<string, number>): string =>
    sections
      .map((s) => {
        const lvl = levels.get(s.id) ?? 0;
        return lvl === 0 ? s.text : rungText(s, lvl);
      })
      .filter((t) => t.trim() !== '')
      .join('\n');

  const neverEvictChars = sections
    .filter((s) => s.neverEvict)
    .reduce((total, s) => total + s.text.length, 0);

  const levels = new Map<string, number>();
  const lastResort = new Map<string, string>();
  const sectionText = (s: BudgetSection): string =>
    lastResort.get(s.id) ?? ((levels.get(s.id) ?? 0) === 0 ? s.text : rungText(s, levels.get(s.id)!));
  function renderOverridden(): string {
    return sections
      .map((s) => overrides?.get(s.id) ?? sectionText(s))
      .filter((t) => t.trim() !== '')
      .join('\n');
  }
  let text = render(levels);

  if (budgetTokens === null || estimateTokens(text) <= budgetTokens) {
    return finish({
      text,
      demoted: [],
      estimatedTokens: estimateTokens(text),
      overBudget: false,
      neverEvictChars,
      flooredSectionIds: [],
      lastResortIds: [],
    }, text, '');
  }

  // Demotion order, decoupled from render order. Stable: equal ranks (and the
  // no-rank case, where rank === index) preserve array order exactly.
  const byRank = sections
    .map((s, index) => ({ s, index }))
    .sort((a, b) => ((a.s.demotionRank ?? a.index) - (b.s.demotionRank ?? b.index)) || (a.index - b.index))
    .map((entry) => entry.s);

  const maxLevels = Math.max(0, ...sections.map((s) => deepestLevel(s)));
  outer:
  for (let level = 1; level <= maxLevels; level++) {
    for (const s of byRank) {
      if (s.neverEvict) continue;
      if (deepestLevel(s) < level) continue;
      levels.set(s.id, level);
      text = render(levels);
      if (estimateTokens(text) <= budgetTokens) break outer;
    }
  }

  // The delivery fit: the ladder is exhausted and what is left would not arrive whole. Sections
  // with a last-resort render fall to it from the END of the snapshot backward (the text the cut
  // would have taken first), until the text fits what carries it.
  // Without this the carrier cuts the TAIL, and the tail is whatever renders last, not what
  // matters least (measured 2026-11-02: 14 KB of pending peer mail pushed a 49 KB snapshot past
  // the hooks, and Objectives onward never reached the agent).
  const fitChars = delivery.deliveryChars;
  if (fitChars !== undefined && estimateTokens(text) > budgetTokens) {
    const renderAll = (): string =>
      sections
        .map(sectionText)
        .filter((t) => t.trim() !== '')
        .join('\n');
    const candidates = sections.filter((s) => s.lastResort !== undefined).reverse();
    for (const s of candidates) {
      if (text.length + FOOTER_RESERVE_CHARS <= fitChars) break;
      const rung = s.lastResort!;
      lastResort.set(s.id, typeof rung === 'function' ? rung() : rung);
      text = renderAll();
    }
  }
  const lastResortIds = sections.filter((s) => lastResort.has(s.id)).map((s) => s.id);

  // Both lists are built in array order so the footer reads top-to-bottom like
  // the document. A section is "floored" only once it has actually been taken
  // to its deepest allowed rung — one nobody touched has spare capacity, not a
  // floor.
  const demoted: Array<{ id: string; level: number }> = [];
  const flooredSectionIds: string[] = [];
  for (const s of sections) {
    const level = levels.get(s.id);
    if (level === undefined) continue;
    demoted.push({ id: s.id, level });
    if (level === deepestLevel(s)) flooredSectionIds.push(s.id);
  }

  // The verdict is taken BEFORE the footer exists, because the footer is chosen
  // from the verdict — measuring after the append would let ~350 chars of
  // footer decide which footer to append.
  const preFooterTokens = estimateTokens(text);
  const overBudget = preFooterTokens > budgetTokens;
  const body = text;

  if (overBudget) {
    text += renderExhaustedFooter(demoted, flooredSectionIds, preFooterTokens, budgetTokens, footer, lastResortIds);
  } else if (demoted.length > 0 || lastResortIds.length > 0) {
    text += renderFittedFooter([...demoted, ...lastResortIds.map((id) => ({ id }))], footer);
    if (lastResortIds.length > 0) text += `\n${pointersNote(lastResortIds)}_`;
  }

  return finish({
    text,
    demoted,
    estimatedTokens: estimateTokens(text),
    overBudget,
    neverEvictChars,
    flooredSectionIds,
    lastResortIds,
  }, body, text.slice(body.length));
}

/** Names the sections the delivery fit took to their pointer render. */
function pointersNote(ids: string[]): string {
  return `Shown as pointers so the rest arrives whole: ${ids.join(', ')} (each names the command that prints it in full).`;
}

/**
 * The ladder ran and the snapshot FITS. Byte-identical to the pre-rank format —
 * small vaults and any vault whose ladder succeeds must see exactly this.
 */
function renderFittedFooter(demoted: Array<{ id: string }>, opts: BudgetFooterOptions = {}): string {
  const ids = demoted.map((d) => d.id).join(', ');
  const recovery = opts.recoveryNote === undefined
    ? [
      'Nothing is lost — every demoted item keeps its file path above, and',
      '`dreamcontext memory recall "<keywords>"` surfaces the full content on demand._',
    ]
    : [`${opts.recoveryNote}_`];
  return [
    '\n\n---',
    `_Budget note: sections demoted to fit the ${opts.subject ?? 'snapshot'} budget (${ids}).`,
    ...recovery,
  ].join('\n');
}

/**
 * The ladder ran and the snapshot STILL does not fit. The old footer claimed
 * "nothing is lost" here too, which was the single most misleading line in the
 * snapshot: the ladder had stripped every section and lost anyway.
 *
 * Deliberately makes NO claim about being cut off — at this point the snapshot
 * is over the TOKEN budget but may still land inline and complete. Only the
 * caller knows whether the harness limit was crossed, and that is what
 * `renderOverBudgetBanner` is for.
 */
function renderExhaustedFooter(
  demoted: Array<{ id: string }>,
  flooredSectionIds: string[],
  tokens: number,
  budgetTokens: number,
  opts: BudgetFooterOptions = {},
  lastResortIds: string[] = [],
): string {
  // When every demoted section is also at its floor — the usual exhausted state
  // — one list tells the whole story. The old footer printed the same ids
  // twice, and those ~250 bytes were once the exact margin that pushed an
  // otherwise-inline snapshot over the harness limit and into the banner.
  const flooredSet = new Set(flooredSectionIds);
  const sameSet = demoted.length === flooredSectionIds.length
    && demoted.every((d) => flooredSet.has(d.id));
  let inventory: string;
  if (demoted.length === 0) {
    // NOT "every section is never-evict": a ceiling-compliant memory file is
    // demotable-typed but carries no rungs, so an empty demoted list no longer
    // implies the never-evict tier is all there is.
    inventory = 'Demoted: none — nothing the ladder can shrink.';
  } else if (sameSet) {
    inventory = `Demoted to their floors: ${demoted.map((d) => d.id).join(', ')}.`;
  } else {
    inventory = `Demoted: ${demoted.map((d) => d.id).join(', ')}. At their floor, unable to shrink further: ${flooredSectionIds.length > 0 ? flooredSectionIds.join(', ') : 'none'}.`;
  }
  // Custom wording (the sub-agent briefing) replaces the recovery and FIX lines
  // as a pair; without it the snapshot's own three lines render untouched.
  const tail = opts.recoveryNote === undefined && opts.fixHint === undefined
    ? [
      'Every demoted item keeps its file path above, and `dreamcontext memory recall "<keywords>"` surfaces the full content —',
      'but you are reading a thinner brain than this project has. FIX: slim the core files below their',
      'ceilings or extract content to knowledge — `dreamcontext doctor` audits every size._',
    ]
    : [
      opts.recoveryNote ?? 'Demoted items keep their file path above; `dreamcontext memory recall "<keywords>"` recovers them.',
      `You are reading less than this project holds. ${opts.fixHint ?? 'FIX: `dreamcontext doctor` audits every size.'}_`,
    ];
  return [
    '\n\n---',
    `_Budget note: the demotion ladder is EXHAUSTED and the ${opts.subject ?? 'snapshot'} is still over budget (${tokens} tok vs ${budgetTokens} tok).`,
    inventory,
    ...(lastResortIds.length > 0
      ? [pointersNote(lastResortIds)]
      : []),
    ...tail,
  ].join('\n');
}

/**
 * The directive that must survive the harness's positional cut, verbatim.
 * Exported so the snapshot's injection site and its tests share one string —
 * this is the only instruction the agent is guaranteed to read when the hook
 * output is persisted to a file.
 */
export const OVERSIZED_SNAPSHOT_DIRECTIVE =
  '> ⚠️ OVERSIZED SNAPSHOT — if a "Full output saved to:" path appears above, you are ' +
  'reading a truncated 2KB preview. Read that full file NOW before doing anything else: ' +
  'the project brain (memory, decisions, tasks, knowledge index, warnings) is in it.';

/** Core files named in the banner before the rest collapse to a count. */
const DEFAULT_BANNER_MAX_CORE_FILES = 4;

export interface OverBudgetBannerInput {
  /** Rendered length of the snapshot, in chars. */
  chars: number;
  /** The ladder's char target (budget tokens × 4). */
  budgetChars: number;
  /** The limit the render is over, as the diagnosis names it. */
  limitLabel: string;
  /** Chars held by the never-evict tier. */
  neverEvictChars: number;
  /** Ids of the never-evict sections, for the diagnosis. */
  neverEvictSectionIds: string[];
  /** Demotable sections that reached their deepest allowed rung. */
  flooredSectionIds: string[];
  /** Core files over `charCeiling` — the actionable cause, most useful first. */
  oversizedCoreFiles: Array<{ relPath: string; chars: number; lines: number }>;
  /** Per-core-file char ceiling being violated. */
  charCeiling: number;
  /**
   * How many core files to name before collapsing the rest to a count.
   * Defaults to 4 — the banner has to fit inside the preview window, and a
   * vault with a dozen core files would otherwise push the FIX out of it.
   * `snapshot-caps.ts` owns tuning; callers pass its constant here.
   */
  maxCoreFiles?: number;
}

/**
 * The loud banner for the one band that actually loses content: the rendered
 * snapshot is past what the session-start hooks can carry, so its tail will not
 * arrive. Two lines, both blockquotes, meant to be placed immediately after the
 * H1 so they land in the part that always arrives — a warning at the end of a
 * file the agent never receives is not a warning.
 */
export function renderOverBudgetBanner(input: OverBudgetBannerInput): string {
  const n = (value: number): string => value.toLocaleString('en-US');
  const cap = input.maxCoreFiles ?? DEFAULT_BANNER_MAX_CORE_FILES;

  const neverEvict = input.neverEvictSectionIds.length > 0
    ? `${n(input.neverEvictChars)} chars are never-evict (${input.neverEvictSectionIds.join(', ')}).`
    : `${n(input.neverEvictChars)} chars are never-evict.`;

  const floored = input.flooredSectionIds.length > 0
    ? `At their floor, unable to shrink further: ${input.flooredSectionIds.join(', ')}.`
    : 'No section could be demoted any further.';

  const named = input.oversizedCoreFiles.slice(0, cap)
    .map((f) => `\`${f.relPath}\` (${n(f.chars)} chars / ${n(f.lines)} lines)`);
  const overflow = input.oversizedCoreFiles.length - named.length;
  const fix = named.length > 0
    ? `FIX: trim ${named.join(', ')}${overflow > 0 ? ` (+${overflow} more — \`dreamcontext doctor\`)` : ''} `
      + `— the ceiling is ${n(input.charCeiling)} chars per core file — by extracting detail to \`knowledge/\`.`
    : `FIX: no single core file is over the ${n(input.charCeiling)}-char ceiling, so the bulk is spread across the brain; `
      + 'extract detail from the largest sections into `knowledge/`.';

  const diagnosis =
    `> ⚠️ CONTEXT IS INCOMPLETE — the snapshot is ${n(input.chars)} chars: past the ladder's `
    + `${n(input.budgetChars)}-char target and over the ${input.limitLabel}. `
    + `${neverEvict} ${floored} ${fix} \`dreamcontext doctor\` reports this on every run.`;

  return `${OVERSIZED_SNAPSHOT_DIRECTIVE}\n${diagnosis}`;
}

// ─── Section-specific demotion builders ─────────────────────────────────────
// Pure string→string transforms used by generateSnapshot to pre-render the
// ladder rungs. Kept here (not in snapshot.ts) so they are unit-testable.

/**
 * Demote the `## Memory` block: inside the `## Technical Decisions` H2
 * section, keep the newest `keep` top-level bullets in full and collapse the
 * rest to a one-line title list. Other H2 sections (Active Memory, Known
 * Issues) are preserved untouched — they are the never-shrink working set.
 */
export function demoteMemoryBlock(block: string, keep: number): string {
  const marker = /^## Technical Decisions\s*$/m;
  const m = marker.exec(block);
  if (!m) return block;
  const start = m.index + m[0].length;
  const nextH2 = block.slice(start).search(/^## /m);
  const end = nextH2 === -1 ? block.length : start + nextH2;
  const section = block.slice(start, end);

  // Split into top-level bullets (lines starting `- ` at column 0); body lines
  // of a bullet (indented or wrapped) stay attached to it.
  const lines = section.split('\n');
  const preamble: string[] = [];
  const bullets: string[][] = [];
  for (const line of lines) {
    if (/^- /.test(line)) bullets.push([line]);
    else if (bullets.length === 0) preamble.push(line);
    else bullets[bullets.length - 1].push(line);
  }
  if (bullets.length <= keep) return block;

  const kept = bullets.slice(0, keep).map((b) => b.join('\n'));
  const titleOf = (b: string[]): string => {
    const head = b[0];
    const bold = /^- \*\*(.+?)\*\*/.exec(head);
    if (bold) return bold[1];
    const plain = head.replace(/^- /, '');
    return plain.length > 90 ? plain.slice(0, 87) + '...' : plain;
  };
  const titles = bullets.slice(keep).map((b) => `- ${titleOf(b)}`);

  const rebuilt = [
    ...preamble,
    ...kept,
    '',
    `### Older decisions (${titles.length} — titles only, \`dreamcontext memory recall\` for detail):`,
    ...titles,
    '',
  ].join('\n');

  return block.slice(0, start) + '\n' + rebuilt.replace(/^\n+/, '') + block.slice(end);
}

/**
 * Demote a task-entry list: keep the first `keep` entries (caller pre-sorts by
 * activity), collapse the rest to a single count line with the recovery
 * command. Entries are the multi-line strings getActiveTaskEntries renders.
 */
export function demoteTaskList(entries: string[], keep: number): string[] {
  if (entries.length <= keep) return entries;
  const rest = entries.length - keep;
  return [
    ...entries.slice(0, keep),
    `- (+${rest} more active task(s) — \`dreamcontext tasks list\` or memory recall)`,
  ];
}
