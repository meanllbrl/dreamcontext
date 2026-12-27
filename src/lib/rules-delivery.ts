/**
 * The one entry that decides which learned rules reach an agent (learning loop C6, C7).
 *
 * Measured after W1 (plan "After W1"): no per-message matcher reaches his repeats without firing on
 * most turns, so rules reach agents by POSITION, never by matching his words:
 *   - session start (and again after a compaction): every active rule meant for this kind of agent,
 *     one line with its id ({@link preferencesBlock}, the snapshot's "His preferences");
 *   - each owner turn (P1): the `always`, hot, own-member and language rules, and a tagged rule whose
 *     event is that turn (communication/owner|question or presentation/report), as "Before you answer
 *     him:" lines (an untagged `report`/`ask` rule rides the session start, where it is obeyed:
 *     talimat-yuku D4);
 *   - finished-work events: the `always` and hot rules, this member's own rules, a tagged rule whose
 *     event is that turn, and a language rule when the turn carries no `[owner language]` line of its
 *     own (untagged `report`/`ask` and the rest are in the session start, talimat-yuku D4; measured:
 *     dropping the hot report rule there cost the events suite ~6 points, so hot stays);
 *   - a sub-agent's start and a dispatch prompt: the `always` and hot rules, and every rule its job
 *     (the dispatch prompt) is about ({@link relevantRules}; never by age: plan hiz-kural-cocuklara);
 *   - a Super child's (or a member child's) first prompt: one {@link briefingBlock} with his general
 *     (`me`) rules and every rule its brief is about;
 *   - before something that cannot be taken back (D16d): the `act` rules and the matching section
 *     of every `at: act` pattern, opened in full, keyed by a fixed command list ({@link actKind}).
 * The owner's own turn stays by position: no per-message matcher reached his repeats there without
 * firing on most turns. A job text (a brief, a dispatch prompt) is long and about one job, so the
 * matcher reads it by windows. `matched[]` carries the rules picked by relevance.
 *
 * Cheap comes from form, never from a count (D4): every rule rides as its headline. The only size
 * limit is the host's: a block that would cross it folds its lightest lines into one "more" line,
 * and nothing is cut mid-rule ({@link foldLines}).
 */
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { isSafeSessionId } from './transcript-locate.js';
import { RELAUNCH_PREFIX, SERVER_NOTE_PREFIX, cardAnswer, promptOwnerText } from './agents/team-roster.js';
import { SUPER_EVENT_PREFIXES } from './super/types.js';
import { foldAscii } from './fold-ascii.js';
import { foldKeys, keysAlign, loadPatterns, stripNonProse, type PatternDoc } from './patterns.js';
import { HOOK_OUTPUT_MAX_CHARS } from './snapshot-budget.js';
import {
  deriveAll, memberStoreRef, personStoreRef, personalRulesVisible, personalStoreRef, projectStoreRef, readStore, RulesStoreError,
  type RuleView,
} from './rules-store.js';
import { closedGateLine, personGate } from './person-gate.js';
import { splitPaths } from './memory-paths.js';
import { isMemoryV2 } from './memory-version.js';
import { reaches, ridesMemberTurn, subAgentKind, type AgentKind } from './rule-audience.js';

// ─── Per-record delivery (plan kural-yeri C1, decisions 9, 12) ──────────────
//
// A rule with at least one event path this CLI knows is TAGGED: on a turn it arrives on its event
// (`guide`, the PreToolUse detectors), not by position; at session start it keeps its one line like
// every rule (an event may never fire in a session). A tagged rule still rides every turn when it is
// `always` (one line, never in per-message relevance), and at session start in full when `critical`.
// Who receives a rule is its audience (rule-audience.ts): every surface but `act` keeps only the rules
// meant for the receiving kind of agent.

/** True when the rule has >=1 known event path (C1: event-loaded). */
export function isTaggedRule(v: Pick<RuleView, 'paths'>): boolean {
  return Array.isArray(v.paths) && v.paths.length > 0 && splitPaths(v.paths).known.length > 0;
}

/** An `always` rule: tagged `--at always` (today), or a tagged record with `always: true`. */
function isAlwaysRule(v: RuleView): boolean {
  return v.at_tag === 'always' || (isTaggedRule(v) && v.always === true);
}

/** Delivered by position as today: an untagged rule, or a tagged `critical` one. */
function byPosition(v: RuleView): boolean {
  return !isTaggedRule(v) || v.severity === 'critical';
}

/** The event paths whose event IS a turn with him (decision 11): answering, asking or reporting to him. */
const OWNER_TURN_PATHS = ['communication/owner', 'communication/question', 'presentation/report'] as const;

/**
 * A rule his own turns and finished work carry: an untagged one tagged `at: report|ask` (today), or a
 * tagged one on a path whose event is that turn (a root covers its leaves). No detector fires for
 * answering him, so without this a tagged rule about how to talk to him would reach no turn at all.
 */
function onOwnerTurn(v: RuleView): boolean {
  if (!isTaggedRule(v)) return v.at_tag === 'report' || v.at_tag === 'ask';
  return splitPaths(v.paths).known.some((p) => OWNER_TURN_PATHS.some((o) => o === p || o.startsWith(`${p}/`)));
}

/**
 * A tagged `critical` rule in full (decision 12). V2: its text alone (plan core-ekrani-v2 D7: a title
 * beside the text says the rule twice). V1 unchanged: headline, id, where, text.
 */
function criticalForm(v: RuleView, v2 = false): string {
  if (v2) return `- ${v.text || v.headline} [${v.id}${whereOf(v)}]`;
  const body = v.text && v.text !== v.headline ? `: ${v.text}` : '';
  return `- ${v.headline} [${v.id}${whereOf(v)}]${body}`;
}

/**
 * The session-start line of one rule: one line each (a hot rule's text rides every turn in full, so
 * not here too); a tagged critical one in full. No rule leaves session start except by its audience:
 * a tagged rule's event may never fire in a session (Acme: 12 of 37 rules reached no agent).
 */
function sessionLine(v: RuleView, v2 = false): string {
  if (isTaggedRule(v) && !isAlwaysRule(v) && v.severity === 'critical') return criticalForm(v, v2);
  return fallbackForm(v);
}

/** A turn's line of an `always` rule: today's short form, one line when tagged. */
function alwaysLine(v: RuleView, v2 = false): string {
  return isTaggedRule(v) ? fallbackForm(v) : shortForm(v, v2);
}

export type DeliverySurface = 'owner' | 'child' | 'dispatch' | 'finished' | 'act' | 'machine';
export type DeliverInput = Record<string, unknown> & { surface: DeliverySurface };

export interface Delivery {
  /** Rules tagged `always` (what he reads), in short form. */
  always: string[];
  /** The moment lines (P1): hot and `report`/`ask` rules; on `act` the opened rules and sections. */
  moment: string[];
  /** Rules and pattern sections matched to the job text (empty: delivery is by position). */
  matched: string[];
  /** Characters of all three arrays as printed. */
  chars: number;
  /** How many rules and pattern cards were considered. */
  considered: number;
}

/** The member a session belongs to (`sessionMember`): its own rules ride with it (D4). */
export interface DeliveryMember { slug: string; scope: 'global' | 'project' }

export interface DeliveryOpts {
  home?: string;
  now?: Date;
  /** This session's member (`sessionMember(process.env, root)`); null or absent: no member store is read. */
  member?: DeliveryMember | null;
  /** Room for the turn's lines (default {@link TURN_LINES_MAX_CHARS}); the host's limit, never a count. */
  max?: number;
  /**
   * The kind of agent that receives the rules (`sessionAgentKind`, `subAgentKind`): only rules meant
   * for it ride ({@link reaches}). Null or absent: every rule (a terminal, an unmarked session).
   */
  kind?: AgentKind | null;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * The text a turn is about: his own words for an owner turn, the Agent prompt for a dispatch, the
 * command line (or the tool's name) for an act; nothing for the rest.
 */
export function jobText(input: DeliverInput): string {
  switch (input.surface) {
    case 'owner':
      return promptOwnerText(str(input.prompt)) ?? '';
    case 'dispatch': {
      const ti = (input.tool_input ?? {}) as Record<string, unknown>;
      return str(ti.prompt);
    }
    case 'act': {
      const ti = (input.tool_input ?? {}) as Record<string, unknown>;
      return str(ti.command) || str(input.tool_name);
    }
    case 'child':
      // A sub-agent's start carries no prompt: the hook hands in its dispatch prompt ({@link takeDispatchJob}).
      return str(input.job);
    default:
      return '';
  }
}

/**
 * Which surface a prompt-hook turn is: `owner` when it carries his words or is his card answer (a tap
 * with no note is still his decision), `finished` for a task notification, a Super event (ended
 * work being reported), a relaunch's continue turn or a server note (the job goes on and will report), `machine` for anything else.
 */
export function promptSurface(prompt: string): DeliverySurface {
  if (promptOwnerText(prompt) !== null || cardAnswer(prompt) !== null) return 'owner';
  if (prompt.includes('<task-notification>') || SUPER_EVENT_PREFIXES.some((p) => prompt.startsWith(p)) || prompt.startsWith(RELAUNCH_PREFIX) || prompt.startsWith(SERVER_NOTE_PREFIX)) return 'finished';
  return 'machine';
}

// ─── The rules in force ─────────────────────────────────────────────────────

export interface RulesInForce {
  /** Active rules of both stores, heaviest first (personal ones only where they are shown). */
  active: RuleView[];
  /** Rules waiting for his word. */
  proposed: RuleView[];
  /** One line each: a store that does not parse, personal rules not shown here. */
  notes: string[];
}

function readViews(read: () => ReturnType<typeof readStore>, label: string, now: Date, notes: string[]): RuleView[] {
  try {
    return deriveAll(read(), now);
  } catch (e) {
    if (e instanceof RulesStoreError) {
      notes.push(`The ${label} rules store is unreadable (${e.message}); its rules are not shown. \`dreamcontext learn list\` names the file.`);
      return [];
    }
    throw e;
  }
}

/** Both stores' rules as an agent would get them; never throws for a missing or broken store. */
export function rulesInForce(contextRoot: string | null, opts: DeliveryOpts = {}): RulesInForce {
  const home = opts.home ?? homedir();
  const now = opts.now ?? new Date();
  const notes: string[] = [];
  const views: RuleView[] = [];
  const shown = contextRoot ? personalRulesVisible(contextRoot, home) : { visible: true, line: null };
  if (shown.visible) views.push(...readViews(() => readStore(personalStoreRef(home)), 'personal', now, notes));
  else if (shown.line) notes.push(shown.line);
  if (contextRoot) views.push(...readViews(() => readStore(projectStoreRef(contextRoot, home)), 'project', now, notes));
  // The person layer (plan kural-yeri C5): only the gate's own store, never another person's.
  if (contextRoot) {
    const gate = personGate(contextRoot, home);
    if (gate) {
      try { views.push(...readViews(() => readStore(personStoreRef(contextRoot, gate, home)), 'person', now, notes)); }
      catch (e) { if (!(e instanceof RulesStoreError)) throw e; }
    } else {
      const line = closedGateLine(contextRoot, home);
      if (line) notes.push(line);
    }
  }
  // THIS member's rules only (SG5: member X's rules reach only X's sessions).
  if (opts.member) {
    const m = opts.member;
    views.push(...readViews(() => readStore(memberStoreRef(m, contextRoot, home)), `${m.slug} member`, now, notes)
      .filter((v) => v.scope === 'member' && v.member === m.slug));
  }
  const heaviest = (a: RuleView, b: RuleView): number => weightOrder(a, b);
  // Only the rules meant for this kind of agent; its own rules and his language ride every agent (D4).
  const forKind = (v: RuleView): boolean => reaches(v, opts.kind) || isOwnMemberRule(v, opts.member) || namesLanguage(v);
  return {
    active: views.filter((v) => v.status === 'active' && forKind(v)).sort(heaviest),
    proposed: views.filter((v) => v.status === 'proposed').sort(heaviest),
    notes,
  };
}

/** Hot first, then repeats, then the most recent saying (the store's byWeight, across both stores). */
function weightOrder(a: RuleView, b: RuleView): number {
  if (a.hot !== b.hot) return a.hot ? -1 : 1;
  if (a.repeats !== b.repeats) return b.repeats - a.repeats;
  const la = a.sayings.at(-1)?.at ?? a.created.at;
  const lb = b.sayings.at(-1)?.at ?? b.created.at;
  return la < lb ? 1 : la > lb ? -1 : 0;
}

// ─── Short form and the host limit ──────────────────────────────────────────

/** One line per rule: its headline and id; a hot rule (said again lately) also carries its text, once. */
function whereOf(v: Pick<RuleView, 'scope'>): string {
  return v.scope === 'me' ? '' : v.scope === 'member' ? ', yours' : v.scope === 'person' ? ', preference in this project' : ', this project';
}

/**
 * True when the headline is only the text's own start, cut (`…`): printing both says the rule twice
 * (talimat-yuku D4), so the text stands alone.
 */
export function headlineIsCut(v: Pick<RuleView, 'headline' | 'text'>): boolean {
  if (!v.text || v.text === v.headline) return false;
  const head = v.headline.replace(/(?:…|\.\.\.)\s*$/, '').trimEnd();
  return head.length > 0 && v.text.startsWith(head);
}

/** `v2`: a hot rule rides as its text alone (plan core-ekrani-v2 D7); V1 keeps headline and text. */
export function shortForm(v: RuleView, v2 = false): string {
  const where = whereOf(v);
  if (v.hot && v.text && (v2 || headlineIsCut(v))) return `- ${v.text} [${v.id}, said again${where}]`;
  if (v.hot && v.text && v.text !== v.headline) return `- ${v.headline} [${v.id}, said again${where}]: ${v.text}`;
  if (v.hot) return `- ${v.headline} [${v.id}, said again${where}]`;
  return `- ${v.headline} [${v.id}${where}]`;
}

/**
 * The line every session receives for a rule that is not hot (plan kural-oneri-kok 5b): the form an
 * edit must carry its change in. `shortForm` stays the delivery itself.
 */
export function fallbackForm(v: RuleView): string {
  return shortForm({ ...v, hot: false });
}

/** {@link fallbackForm} without its list dash and `[id…]` tail: what a card and a receipt show him. */
export function fallbackShown(v: Pick<RuleView, 'id' | 'headline'>): string {
  return v.headline;
}

/** The full text of a rule, for the `act` opening. */
function fullForm(v: RuleView, v2 = false): string {
  if (v2 || headlineIsCut(v)) return `- ${v.text || v.headline} [${v.id}]`;
  return v.text && v.text !== v.headline ? `- ${v.headline} [${v.id}]: ${v.text}` : `- ${v.headline} [${v.id}]`;
}

/**
 * Keep whole lines, heaviest first (the order given), inside `max` characters; the lines that do
 * not fit fold into one "more" line naming how many and where they are. Never cuts a line.
 */
export function foldLines(lines: readonly string[], max: number, more: (n: number) => string): string[] {
  const out: string[] = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const rest = lines.length - i - 1;
    const tail = rest > 0 ? more(rest).length + 1 : 0;
    if (used + line.length + 1 + tail > max) {
      out.push(more(lines.length - i));
      return out;
    }
    out.push(line);
    used += line.length + 1;
  }
  return out;
}

const MORE_LINE = (n: number): string => `- … ${n} more: \`dreamcontext learn list\``;

/** The "more" line when a member's own rules may be among the folded ones. */
function moreLine(member: DeliveryMember | null | undefined): (n: number) => string {
  return member ? (n) => `- … ${n} more: \`dreamcontext learn list\` (yours: \`dreamcontext learn list --member ${member.slug}\`)` : MORE_LINE;
}

/**
 * A rule that names his language (D4): it rides every non-machine turn on every surface, untagged
 * or not (how a member answered him in English five times). Whole words, folded.
 */
const LANGUAGE_WORDS: readonly string[] = ['turkce', 'turkish', 'ingilizce', 'english', 'dil', 'dilde', 'dilinde', 'language'];
export function namesLanguage(v: Pick<RuleView, 'headline' | 'text' | 'says'>): boolean {
  const words = new Set(fold([v.headline, v.text, ...v.says].join(' ')).split(/[^a-z0-9]+/).filter(Boolean));
  return LANGUAGE_WORDS.some((w) => words.has(w));
}

/** Whether `v` is the session member's own rule: it rides whole on every turn it acts on (D4). */
function isOwnMemberRule(v: RuleView, member: DeliveryMember | null | undefined): boolean {
  return !!member && v.scope === 'member' && v.member === member.slug;
}

// ─── Session start ──────────────────────────────────────────────────────────

/** Room the session-start block may take: well inside one session-start part (9,800 chars). */
export const PREFERENCES_BLOCK_MAX_CHARS = 6_000;

/**
 * The snapshot's "His preferences" block: every active rule in short form with its id, heaviest
 * first, then the ids still waiting for his word. Null when there is nothing to say.
 */
export function preferencesBlock(contextRoot: string, opts: DeliveryOpts & { max?: number } = {}): string | null {
  const r = rulesInForce(contextRoot, opts);
  // The session member's own rules ride whole wherever it works (D4), tagged or not, as on its turns.
  const v2 = isMemoryV2(contextRoot);
  const shown = r.active.map((v) => (isOwnMemberRule(v, opts.member) && !isAlwaysRule(v) ? shortForm(v, v2) : sessionLine(v, v2)));
  if (shown.length === 0 && r.proposed.length === 0 && r.notes.length === 0) return null;
  const L: string[] = ['### His preferences (learned rules, `dreamcontext learn`)', ''];
  if (shown.length > 0) {
    L.push('Every rule below is in force. Follow each one; edit one by its id (`learn --same|--replaces <id>`), never add a twin.');
    if (opts.member && r.active.some((v) => isOwnMemberRule(v, opts.member))) {
      L.push(`The lines marked "yours" are how YOU (${opts.member.slug}) work, in every project: his corrections of your own work.`);
    }
    L.push(...foldLines(shown, opts.max ?? PREFERENCES_BLOCK_MAX_CHARS, moreLine(opts.member)));
  }
  if (r.proposed.length > 0) {
    const ids = r.proposed.map((v) => v.id).join(', ');
    L.push(`Waiting for his word (proposed, not in force): ${ids}. In the app's chat show each as its card (\`{"type":"learned","id":"<id>"}\` in a dream-view block); elsewhere name them and say \`dreamcontext learn keep <id>\` keeps one.`);
  }
  L.push(...r.notes);
  return L.join('\n');
}

// ─── Relevance to a job (plan hiz-kural-cocuklara D1) ───────────────────────

/** Job keys one window spans: a rule applies when its keys are said close together. */
export const RELEVANCE_WINDOW = 8;
/** The weight a rule's distinct keys must reach inside one window. */
export const RELEVANCE_MIN_WEIGHT = 2.5;

function ruleKeys(v: RuleView): Set<string> {
  return foldKeys([v.headline, v.text, ...v.says, v.when].join(' '));
}

/** The job's folded keys in order (code, paths and tagged blocks dropped first). */
function jobKeySeq(job: string): string[] {
  const out: string[] = [];
  for (const raw of stripNonProse(job).split(/[^\p{L}\p{N}]+/u)) {
    if (!raw) continue;
    for (const k of foldKeys(raw)) out.push(k);
  }
  return out;
}

/**
 * The rules a job text (a brief, a dispatch prompt) is about: a rule applies when distinct keys of
 * its own (headline, text, says, when) are found inside ONE window of {@link RELEVANCE_WINDOW} job
 * keys and weigh at least {@link RELEVANCE_MIN_WEIGHT}. A key weighs by its share of `rules`: said
 * by half of them or more 0, a fifth or more 0.5, else 1 (all 1 under 8 rules). A window and not the
 * whole text, so a long brief that touches many words does not pull in every rule. No count cap:
 * what applies rides. Order: the given order (heaviest first). Pure, never throws.
 */
export function relevantRules(job: string, rules: readonly RuleView[]): RuleView[] {
  if (!job.trim() || rules.length === 0) return [];
  const seq = jobKeySeq(job);
  if (seq.length === 0) return [];
  const keysOf = new Map(rules.map((v) => [v.id, ruleKeys(v)]));
  const df = new Map<string, number>();
  for (const ks of keysOf.values()) for (const k of ks) df.set(k, (df.get(k) ?? 0) + 1);
  const n = rules.length;
  const weight = (k: string): number => {
    if (n < 8) return 1;
    const share = (df.get(k) ?? 1) / n;
    return share >= 0.5 ? 0 : share >= 0.2 ? 0.5 : 1;
  };
  const out: RuleView[] = [];
  for (const v of rules) {
    const ks = [...keysOf.get(v.id)!].filter((k) => weight(k) > 0);
    if (ks.length === 0) continue;
    const at = seq.map((q) => ks.find((k) => keysAlign(k, q)) ?? null);
    let hit = false;
    for (let i = 0; i < seq.length && !hit; i++) {
      if (!at[i]) continue;
      const seen = new Set<string>();
      let sum = 0;
      for (let j = i; j < Math.min(seq.length, i + RELEVANCE_WINDOW); j++) {
        const k = at[j];
        if (k && !seen.has(k)) { seen.add(k); sum += weight(k); }
      }
      if (sum >= RELEVANCE_MIN_WEIGHT) hit = true;
    }
    if (hit) out.push(v);
  }
  return out;
}

/** A rule picked by relevance or for a briefing: its whole text (the headline is cut), id and where. */
export function textForm(v: RuleView): string {
  const where = whereOf(v);
  const said = v.hot ? ', said again' : '';
  const body = v.text && v.text !== v.headline ? v.text : v.headline;
  return `- ${body} [${v.id}${said}${where}]`;
}

/**
 * The rule ids inside a prompt's own `<dreamcontext-owner-rules>` block (a child's first prompt).
 * The LAST block counts: ours is appended at the end, so an earlier quoted copy in the brief's own
 * text never stands in for it.
 */
export function idsInRulesBlock(prompt: string): Set<string> {
  const out = new Set<string>();
  const a = prompt.lastIndexOf(DISPATCH_RULES_OPEN);
  if (a < 0) return out;
  const b = prompt.indexOf(DISPATCH_RULES_CLOSE, a);
  const block = prompt.slice(a, b < 0 ? undefined : b);
  for (const m of block.matchAll(/\[([a-z0-9]{4,24})[,\]]/g)) out.add(m[1]!);
  return out;
}

// ─── Turn delivery ──────────────────────────────────────────────────────────

/**
 * Room the per-turn lines may take inside the one prompt hook addition: the rules are its must-print
 * part, so they get all of it but the room the other must lines take; memory takes what they leave.
 */
export const TURN_LINES_MAX_CHARS = HOOK_OUTPUT_MAX_CHARS - 1_800;

function empty(considered = 0): Delivery {
  return { always: [], moment: [], matched: [], chars: 0, considered };
}

function sized(d: Omit<Delivery, 'chars'>): Delivery {
  const chars = [...d.always, ...d.moment, ...d.matched].reduce((n, l) => n + l.length + 1, 0);
  return { ...d, chars };
}

/**
 * What rules ride with this turn, by position (see the file head). Never throws: a broken store is
 * a note in the session-start block, and here it delivers nothing.
 */
export function deliverForTurn(root: string, input: DeliverInput, opts: DeliveryOpts = {}): Delivery {
  if (input.surface === 'machine') return empty();
  // Before something that cannot be taken back every rule rides, whoever acts (safety); a sub-agent
  // and a dispatch prompt go to a helper: its member's kind, else a child (never the Super).
  const kind = input.surface === 'act' ? null
    : opts.kind !== undefined ? opts.kind
    : input.surface === 'child' || input.surface === 'dispatch' ? subAgentKind(opts.member) : null;
  let r: RulesInForce;
  try { r = rulesInForce(root, { ...opts, kind }); } catch { return empty(); }
  if (input.surface === 'act') return actDelivery(root, input, r.active);
  const v2 = isMemoryV2(root);
  // A child's first prompt already carries its rules block: those ids are not printed twice (owner
  // turn only; lines are only removed, so the memory room never shrinks).
  const inPrompt = input.surface === 'owner' ? idsInRulesBlock(str(input.prompt)) : new Set<string>();
  // A member's turn: only rules meant for every agent (its session start keeps the rest), its own, his language.
  const forTurn = r.active.filter((v) => ridesMemberTurn(v, kind) || isOwnMemberRule(v, opts.member) || namesLanguage(v));
  const active = inPrompt.size > 0 ? forTurn.filter((v) => !inPrompt.has(v.id)) : forTurn;
  // A tagged rule whose event is a turn with him (decision 11) rides that turn; an untagged
  // `report`/`ask` rule rides the session start only, where it is obeyed (talimat-yuku D4, E6).
  const ownerEvent = (v: RuleView): boolean => isTaggedRule(v) && onOwnerTurn(v);
  // Finished work (a Super event, a task notification, a relaunch): the session start already holds
  // every rule, so `always` and hot rules ride, this member's own rules, a tagged rule whose event is
  // this turn, and a language rule when the turn does not carry its own `[owner language]` line
  // (talimat-yuku D4). A finished turn is where a result is reported: the events suite lost the hot
  // report rule's line when it left (2026-12-10).
  if (input.surface === 'finished') {
    const langLine = str(input.prompt).includes('[owner language]');
    const own = active.filter((v) => isAlwaysRule(v) || v.hot || isOwnMemberRule(v, opts.member) || ownerEvent(v) || (!langLine && namesLanguage(v)));
    const lines = foldLines(own.map((v) => shortForm(v, v2)), opts.max ?? TURN_LINES_MAX_CHARS, moreLine(opts.member));
    return sized({ always: [], moment: lines, matched: [], considered: r.active.length });
  }
  // `always` rides first; then this member's own rules (whole, D4), a rule naming his language, hot
  // rules, and on his turns a tagged rule whose event is that turn.
  // A tagged rule rides by position only when always (one line) or critical; else on its event (C1).
  const always = active.filter(isAlwaysRule);
  const rest = active.filter((v) => !isAlwaysRule(v) && (v.hot
    || isOwnMemberRule(v, opts.member)
    || namesLanguage(v)
    || (input.surface === 'owner' && ownerEvent(v))));
  // A sub-agent and a dispatch prompt also get every other rule its job is about (never by age); a
  // tagged rule only when critical, and never an always one (decision 9).
  const taken = new Set([...always, ...rest].map((v) => v.id));
  const relevant = input.surface === 'child' || input.surface === 'dispatch'
    ? relevantRules(jobText(input), forTurn.filter((v) => !isTaggedRule(v) || (v.severity === 'critical' && !v.always))).filter((v) => !taken.has(v.id))
    : [];
  const lines = foldLines([...always.map((v) => alwaysLine(v, v2)), ...rest.map((v) => shortForm(v, v2)), ...relevant.map(textForm)], opts.max ?? TURN_LINES_MAX_CHARS, moreLine(opts.member));
  const a = Math.min(always.length, lines.length);
  const m = Math.min(always.length + rest.length, lines.length);
  return sized({
    always: lines.slice(0, a),
    moment: lines.slice(a, m),
    matched: lines.slice(m),
    considered: r.active.length,
  });
}

/** The P1 text for an owner turn or a finished-work event; null when no rule rides. */
export function momentLines(d: Delivery): string | null {
  const lines = [...d.always, ...d.moment, ...d.matched];
  if (lines.length === 0) return null;
  return ['Before you answer him (his rules in force, `dreamcontext learn`):', ...lines].join('\n');
}

/** The block a sub-agent gets at its start and inside its dispatch prompt; null when none rides. */
export function helperLines(d: Delivery): string | null {
  const lines = [...d.always, ...d.moment, ...d.matched];
  if (lines.length === 0) return null;
  return ['His rules for every agent (the owner\'s, `dreamcontext learn`):', ...lines,
    'The rest: `dreamcontext learn list --me`.'].join('\n');
}

/** The delimiters a dispatch prompt's appended rules sit between. */
export const DISPATCH_RULES_OPEN = '<dreamcontext-owner-rules>';
export const DISPATCH_RULES_CLOSE = '</dreamcontext-owner-rules>';

/** The dispatch prompt with the rules appended between the delimiters; null when nothing changes. */
export function appendToDispatch(prompt: string, d: Delivery): string | null {
  const block = helperLines(d);
  if (!block || prompt.includes(DISPATCH_RULES_OPEN)) return null;
  return `${prompt}\n\n${DISPATCH_RULES_OPEN}\n${block}\n${DISPATCH_RULES_CLOSE}`;
}

// ─── A Super child's briefing (plan hiz-kural-cocuklara D2) ─────────────────

/** How much of each brain file a brief names is read for relevance. */
export const BRIEF_FILE_MAX_BYTES = 64 * 1024;
/** How much all the files one brief names may add together (bytes read, not a count of files). */
export const BRIEF_TOTAL_MAX_BYTES = 256 * 1024;

function readHead(file: string, max: number): string {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(max);
    const n = readSync(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString('utf-8');
  } finally { closeSync(fd); }
}

/**
 * The text a child's brief is about: the prompt, then each `.md` file it names inside the brain
 * project (`_dream_context/…` relative to it, or absolute), one hop. A file is read only when it is
 * not a link, is a regular file and its real path stays inside the brain project; first 64 KB.
 * Anything unreadable is skipped. Never throws.
 */
export function briefText(contextRoot: string, prompt: string): string {
  const parts = [prompt];
  let top: string;
  try { top = realpathSync(dirname(contextRoot)); } catch { return prompt; }
  const seen = new Set<string>();
  let left = BRIEF_TOTAL_MAX_BYTES;
  for (const m of prompt.matchAll(/(?:^|[\s`'"(\[<])((?:\/|_dream_context\/)[^\s`'"()<>\[\]]*?\.md)(?=$|[\s`'"()<>\[\],.;:!?])/g)) {
    if (left <= 0) break;
    const named = m[1]!;
    const abs = isAbsolute(named) ? named : join(dirname(contextRoot), named);
    if (seen.has(abs)) continue;
    seen.add(abs);
    try {
      const st = lstatSync(abs);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const real = realpathSync(abs);
      if (real !== top && !real.startsWith(top + sep)) continue;
      const head = readHead(real, Math.min(BRIEF_FILE_MAX_BYTES, left));
      left -= Buffer.byteLength(head, 'utf-8');
      parts.push(head);
    } catch { /* not there, not readable: skipped */ }
  }
  return parts.join('\n\n');
}

/**
 * The rules block a Super child's (or a member child's) first prompt ends with: `always`, every
 * `me` rule (how to work with him in general: it applies to any agent that works for him), hot,
 * language, the member's own rules, and every project rule the brief is about ({@link relevantRules}
 * over `job`, see {@link briefText}). Whole text, folded at {@link PREFERENCES_BLOCK_MAX_CHARS}.
 * Null when none rides or anything fails.
 */
export function briefingBlock(contextRoot: string, job: string, opts: DeliveryOpts = {}): string | null {
  try {
    const r = rulesInForce(contextRoot, { ...opts, kind: opts.kind !== undefined ? opts.kind : subAgentKind(opts.member) });
    if (r.active.length === 0) return null;
    const relevant = new Set(relevantRules(job, r.active.filter((v) => !isTaggedRule(v) || (v.severity === 'critical' && !v.always))).map((v) => v.id));
    // His own rules (how to work with him) ride every briefing, tagged or not: a tagged one's event
    // may never fire in the child's session (it lost 5azoa64hmr that way).
    const pick = r.active.filter((v) => isAlwaysRule(v) || v.hot
      || isOwnMemberRule(v, opts.member) || namesLanguage(v)
      || v.scope === 'me' || v.scope === 'person'
      || (byPosition(v) && relevant.has(v.id)));
    if (pick.length === 0) return null;
    const always = pick.filter(isAlwaysRule);
    const rest = pick.filter((v) => !isAlwaysRule(v));
    const lines = foldLines([...always.map((v) => (isTaggedRule(v) ? alwaysLine(v) : textForm(v))), ...rest.map(textForm)], opts.max ?? PREFERENCES_BLOCK_MAX_CHARS, moreLine(opts.member));
    return [DISPATCH_RULES_OPEN, 'His rules for this job (the owner\'s, in force, `dreamcontext learn`):', ...lines,
      'The rest: `dreamcontext learn list`.', DISPATCH_RULES_CLOSE].join('\n');
  } catch { return null; }
}

// ─── A dispatch's job for its sub-agent's start (plan hiz-kural-cocuklara D2, R2) ─

/** Where a dispatch's job waits for its sub-agent's start: `~/.dreamcontext/state/dispatch-jobs`. */
export function dispatchJobDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'state', 'dispatch-jobs');
}

/** A stash lives this long: PreToolUse to SubagentStart takes seconds; older is never read. */
export const DISPATCH_JOB_TTL_MS = 2 * 60 * 1000;
/** The most of a dispatch prompt a stash keeps. */
export const DISPATCH_JOB_MAX_CHARS = 32 * 1024;

const agentTypeOf = (t: string | null | undefined): string => (t && t.trim() ? t.trim() : 'general-purpose');

/** The dir, every component checked not to be a link; null when one is (or it cannot be made). */
function safeJobDir(home: string, create: boolean): string | null {
  const dir = dispatchJobDir(home);
  for (const p of [join(home, '.dreamcontext'), join(home, '.dreamcontext', 'state'), dir]) {
    try { if (lstatSync(p).isSymbolicLink()) return null; } catch { if (!create) return null; }
  }
  if (create) {
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return null; }
    try { if (lstatSync(dir).isSymbolicLink()) return null; } catch { return null; }
  }
  return dir;
}

interface JobStash { file: string; job: string }

function liveStashes(dir: string, session: string, type: string, now: number): JobStash[] {
  const out: JobStash[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(`${session}.`) || !name.endsWith('.json')) continue;
    const file = join(dir, name);
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const raw = JSON.parse(readFileSync(file, 'utf-8')) as { type?: unknown; job?: unknown; at?: unknown };
      const at = typeof raw.at === 'number' ? raw.at : NaN;
      if (!(now - at >= 0 && now - at <= DISPATCH_JOB_TTL_MS)) continue;
      if (raw.type !== type || typeof raw.job !== 'string') continue;
      out.push({ file, job: raw.job });
    } catch { /* raced or broken: skipped */ }
  }
  return out;
}

/**
 * Keep a dispatch's prompt for its sub-agent's start (auto mode, where the prompt is not rewritten):
 * `<session>.<ms>-<pid>-<hex>.json`, 0600 in a 0700 dir, stashes past the TTL pruned. Never throws.
 */
export function stashDispatchJob(session: string, type: string | null | undefined, job: string, opts: { home?: string; now?: Date } = {}): void {
  if (!isSafeSessionId(session) || !job.trim()) return;
  const home = opts.home ?? homedir();
  const now = (opts.now ?? new Date()).getTime();
  try {
    const dir = safeJobDir(home, true);
    if (!dir) return;
    const file = join(dir, `${session}.${now}-${process.pid}-${randomBytes(4).toString('hex')}.json`);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ type: agentTypeOf(type), job: job.slice(0, DISPATCH_JOB_MAX_CHARS), at: now }), { mode: 0o600 });
    renameSync(tmp, file);
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      try { if (now - lstatSync(p).mtimeMs > DISPATCH_JOB_TTL_MS) rmSync(p, { force: true }); } catch { /* raced */ }
    }
  } catch { /* a stash is a nicety: the sub-agent still gets today's set */ }
}

/**
 * The dispatch prompt a sub-agent of `type` started from in this session: exactly one live stash is
 * claimed (renamed, read, deleted); several (a parallel fan-out, an orphan) give their texts
 * together and none is claimed (they age out), so a sub-agent never gets fewer rules than today.
 * Null when none, or on any error. Never throws.
 */
export function takeDispatchJob(session: string, type: string | null | undefined, opts: { home?: string; now?: Date } = {}): string | null {
  if (!isSafeSessionId(session)) return null;
  const home = opts.home ?? homedir();
  const now = (opts.now ?? new Date()).getTime();
  try {
    const dir = safeJobDir(home, false);
    if (!dir) return null;
    const live = liveStashes(dir, session, agentTypeOf(type), now);
    if (live.length === 0) return null;
    if (live.length > 1) return live.map((s) => s.job).join('\n\n');
    const one = live[0]!;
    const claimed = `${one.file}.claimed-${process.pid}`;
    try { renameSync(one.file, claimed); } catch { return null; }
    rmSync(claimed, { force: true });
    return one.job;
  } catch { return null; }
}

// ─── New since this session started (D5) ────────────────────────────────────

/** Where a session's stamp lives: `~/.dreamcontext/state/session-stamps/<session>.json`. */
export function sessionStampDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'state', 'session-stamps');
}

const STAMP_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function stampFile(home: string, session: string): string | null {
  if (!isSafeSessionId(session)) return null;
  return join(sessionStampDir(home), `${session}.json`);
}

/**
 * Stamp the session's start (the session-start hook: startup, resume, clear and compaction, when
 * the snapshot delivers every rule again). Old stamps are pruned by age. Never throws.
 */
export function stampSession(session: string, opts: { home?: string; now?: Date } = {}): void {
  const home = opts.home ?? homedir();
  const now = opts.now ?? new Date();
  const file = stampFile(home, session);
  if (!file) return;
  try {
    const dir = sessionStampDir(home);
    for (const p of [join(home, '.dreamcontext'), join(home, '.dreamcontext', 'state'), dir]) {
      try { if (lstatSync(p).isSymbolicLink()) return; } catch { /* created below */ }
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ rulesSince: now.toISOString() })}\n`, { mode: 0o600 });
    renameSync(tmp, file);
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      try { if (now.getTime() - statSync(p).mtimeMs > STAMP_MAX_AGE_MS) rmSync(p, { force: true }); } catch { /* raced */ }
    }
  } catch { /* a stamp is a nicety: never block a session */ }
}

/** The session's start stamp, or null (no stamp, a bad id, a link). */
export function readSessionStamp(session: string, home: string = homedir()): string | null {
  const file = stampFile(home, session);
  if (!file) return null;
  try {
    if (lstatSync(file).isSymbolicLink()) return null;
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { rulesSince?: unknown };
    return typeof raw.rulesSince === 'string' && !Number.isNaN(Date.parse(raw.rulesSince)) ? raw.rulesSince : null;
  } catch { return null; }
}

/**
 * D5: every active rule written after this session's stamp, through the same visibility as
 * {@link rulesInForce} (his store where shown, this project, THIS member only), so a rule he gave
 * while the session was open is in front of it on its next turn. Null when none (or no stamp).
 */
export function newSinceLines(root: string | null, session: string, opts: DeliveryOpts = {}): string | null {
  const since = readSessionStamp(session, opts.home);
  if (!since) return null;
  let r: RulesInForce;
  try { r = rulesInForce(root, opts); } catch { return null; }
  // Session start carries every rule meant for this agent, so does the news of one written since.
  const fresh = r.active.filter((v) => v.changed_at > since);
  if (fresh.length === 0) return null;
  return ['New since this session started (in force now):', ...foldLines(fresh.map((v) => shortForm(v, !!root && isMemoryV2(root))), 2_000, moreLine(opts.member))].join('\n');
}

// ─── Before something that cannot be taken back (D16d) ──────────────────────

export type ActKind = 'npm publish' | 'git push' | 'git tag' | 'gh release' | 'gh pr merge' | 'send';

/** The words a rule or a pattern section about each act names (folded, lower case). */
const ACT_WORDS: Record<ActKind, readonly string[]> = {
  'npm publish': ['publish', 'npm', 'yayin', 'release', 'surum'],
  'git push': ['push'],
  'git tag': ['tag', 'etiket'],
  'gh release': ['release', 'surum', 'yayin'],
  'gh pr merge': ['merge', 'birlestir'],
  send: ['send', 'post', 'publish', 'gonder', 'paylas', 'yayin', 'mesaj', 'message'],
};
const ALL_ACT_WORDS = [...new Set(Object.values(ACT_WORDS).flat())];

const fold = (s: string): string => foldAscii(s).toLowerCase();

/**
 * Words of each simple command (split on ; & | newlines and parentheses). Quoted text is one
 * opaque word first, so a commit message or a heredoc line that says "push" or "publish" is
 * never read as the command itself.
 */
function simpleCommands(command: string): string[][] {
  const unquoted = command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, '__q__');
  return unquoted.split(/[;&|\n()]+/).map((seg) => seg.trim().split(/\s+/).filter(Boolean)).filter((t) => t.length > 0);
}

/** Words that run the next one as the command (`sudo git push`, `env X=1 git push`). */
const PREFIX_WORDS: readonly string[] = ['sudo', 'command', 'exec', 'env', 'time', 'nohup', 'nice'];

/** Options that take the next word as their value, per binary (`git -C dir`, `npm -w pkg`). */
const VALUE_OPTIONS: Record<string, readonly string[]> = {
  git: ['-C', '-c', '--git-dir', '--work-tree', '--namespace'],
  npm: ['-w', '--workspace', '--prefix', '--registry', '--tag', '--otp', '--access'],
  pnpm: ['-C', '--dir', '-F', '--filter', '--registry', '--tag', '--otp'],
  yarn: ['--cwd'],
  gh: ['-R', '--repo'],
};

/**
 * The positional words after `bin` in one simple command: options and their values skipped, so
 * `git -C dir push` gives `push`. The binary is the command word itself (a path ending in `/git`
 * counts); an env assignment or `sudo`/`command`/`exec` before it is skipped. Null: not this binary.
 */
function positionals(t: readonly string[], bin: string): string[] | null {
  let i = 0;
  while (i < t.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i]!) || PREFIX_WORDS.includes(t[i]!))) i += 1;
  const head = t[i];
  if (!head || (head !== bin && !head.endsWith(`/${bin}`))) return null;
  const takesValue = VALUE_OPTIONS[bin] ?? [];
  const out: string[] = [];
  for (let j = i + 1; j < t.length; j += 1) {
    const w = t[j]!;
    if (w.startsWith('-')) {
      if (!w.includes('=') && takesValue.includes(w)) j += 1;
      continue;
    }
    out.push(w);
  }
  return out;
}

/**
 * The act a tool call is, from a short fixed list, or null. The act is the binary's own
 * subcommand (`git push`, `cd x && npm publish`, `git -C dir push`), never a word inside quotes or
 * a later argument (`git commit -m "fix push token"`, `git stash push`); an MCP tool counts when
 * its own name says it sends, posts or publishes. Pure and cheap: a call that is not on the list
 * reads no store.
 */
export function actKind(toolName: string, toolInput: Record<string, unknown>): ActKind | null {
  if (toolName === 'Bash') {
    const command = str(toolInput.command);
    if (!command) return null;
    for (const t of simpleCommands(command)) {
      for (const bin of ['npm', 'pnpm', 'yarn']) {
        const pos = positionals(t, bin);
        // `yarn npm publish` is Yarn 2+'s publish.
        if (pos?.[0] === 'publish' || (bin === 'yarn' && pos?.[0] === 'npm' && pos[1] === 'publish')) return 'npm publish';
      }
      const git = positionals(t, 'git');
      if (git?.[0] === 'push') return 'git push';
      if (git?.[0] === 'tag') {
        const i = t.indexOf('tag');
        const args = t.slice(i + 1);
        if (args.length > 0 && !args.some((a) => a === '-l' || a === '--list' || a === '-v' || a === '--verify' || a === '-n')) return 'git tag';
      }
      const gh = positionals(t, 'gh');
      if (gh?.[0] === 'release' && ['create', 'upload', 'edit', 'delete'].includes(gh[1] ?? '')) return 'gh release';
      if (gh?.[0] === 'pr' && gh[1] === 'merge') return 'gh pr merge';
    }
    return null;
  }
  if (toolName.startsWith('mcp__')) {
    const own = toolName.split('__').slice(2).join('__') || toolName;
    if (/(^|[_\-.])(send|post|publish|reply|broadcast)/i.test(own) || /(send|post|publish)(_|$)/i.test(own)) return 'send';
  }
  return null;
}

function mentions(text: string, words: readonly string[]): number {
  const t = fold(text);
  let n = 0;
  for (const w of words) if (t.includes(w)) n += 1;
  return n;
}

/** An `act` rule applies to this act when it names it, or when it names no act at all. */
function actRuleApplies(v: RuleView, kind: ActKind): boolean {
  const text = [v.headline, v.text, ...v.says].join(' ');
  return mentions(text, ACT_WORDS[kind]) > 0 || mentions(text, ALL_ACT_WORDS) === 0;
}

interface Section { title: string; body: string }

function sectionsOf(file: string): { lead: Section; sections: Section[] } {
  let raw = '';
  try { raw = readFileSync(file, 'utf-8'); } catch { return { lead: { title: '', body: '' }, sections: [] }; }
  const text = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const parts = text.split(/^(?=## )/m);
  const leadText = parts[0]?.startsWith('## ') ? '' : (parts.shift() ?? '');
  return {
    lead: { title: '', body: leadText.trim() },
    sections: parts.map((p) => ({ title: p.split('\n', 1)[0]!.replace(/^##\s*/, '').trim(), body: p.trim() })),
  };
}

/** Room the opened text may take inside the refusal's reason. */
export const ACT_TEXT_MAX_CHARS = 8_000;

function actDelivery(root: string, input: DeliverInput, active: RuleView[]): Delivery {
  const ti = (input.tool_input ?? {}) as Record<string, unknown>;
  const kind = actKind(str(input.tool_name), ti);
  if (!kind) return empty();
  // A tagged rule reaches an act through its event's detector row (W2), never through `at: act` here.
  const v2 = isMemoryV2(root);
  const rules = active.filter((v) => v.at_tag === 'act' && byPosition(v) && actRuleApplies(v, kind)).map((v) => fullForm(v, v2));
  let patterns: PatternDoc[] = [];
  try { patterns = loadPatterns(root).filter((p) => p.act && !p.generated); } catch { patterns = []; }
  const opened: string[] = [];
  const words = ACT_WORDS[kind];
  for (const p of patterns) {
    const { lead, sections } = sectionsOf(p.file);
    const hits = sections.map((s) => ({ s, n: mentions(s.body, words) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
    if (hits.length === 0 && mentions(`${p.name} ${p.description} ${lead.body}`, words) === 0) continue;
    const bodies = hits.length > 0 ? hits.map((h) => h.s.body) : [lead.body || sections[0]?.body || ''];
    opened.push(`From the pattern ${p.relPath}:`, ...bodies.filter(Boolean));
  }
  const all = [...rules, ...opened];
  if (all.length === 0) return empty(active.length + patterns.length);
  const lines = foldLines(all, ACT_TEXT_MAX_CHARS, (n) => `- … ${n} more: \`dreamcontext learn list\` and the patterns named above`);
  return sized({ always: [], moment: lines, matched: [], considered: active.length + patterns.length });
}

/** The first words of the stop before an act; sleep's tool-error tally skips results that carry it. */
export const ACT_REFUSAL_LEAD = 'Not run yet: this is `';

/** The refusal's reason before an act: the opened text, then "run it again once this holds". */
export function actRefusal(kind: ActKind, d: Delivery): string | null {
  if (d.moment.length === 0) return null;
  return [
    `${ACT_REFUSAL_LEAD}${kind}\`, which cannot be taken back, and his rules for it say:`,
    ...d.moment,
    'Do what they say first, then run the same call again once this holds (it is not stopped twice in this session).',
  ].join('\n');
}
