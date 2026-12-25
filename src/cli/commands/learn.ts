/**
 * `dreamcontext learn` (learning loop C1): one verb on every surface.
 *
 * It decides nothing that needs judgement. The agent says the scope, same-or-new and his words;
 * `learn` verifies (gate G1 against the owner-words ledger), stores the rule as an event history
 * (src/lib/rules-store.ts), and prints the one line the agent repeats to him.
 *
 *   line 1  LEARNED <id> <status> <scope>
 *   line 2  his line, in Turkish, no command in it (repeat it verbatim)
 *
 * Three stores (plan global-uye-ogrenme D1): `me` (him, every project), `project` (this product),
 * `member` (how one AI Team member works, every project it works in). In a member's session
 * `--member` defaults to that member, and its process writes only its OWN store (`own_member_only`).
 * An agent only ADDS or NARROWS a member's rules (create, replace, same, keep on his word; undo,
 * supersede): an edit or a move is his, at his own shell or through one `run` card (D2).
 *
 * Idempotency, one rule for every caller: the same cited turns with the same text return the
 * first receipt; a call whose quotes all resolve to turns an existing record already cites, and
 * whose text clears the twin bar against it, IS that record (a retry, a forwarded line, a sleep run
 * repeated after a failure); a different text citing the same turn is a new record.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Command } from 'commander';
import { resolveContextRoot } from '../../lib/context-path.js';
import { readGitIdentity } from '../../lib/git-sync/git.js';
import { ownerProcess, sessionMember, sessionMemberSlug } from '../../lib/agents/session-member.js';
import { memberScope, globalAgentExists } from '../../lib/agents/scope.js';
import { ensureAgentsGitignore, getAgent } from '../../lib/agents/store.js';
import { ownerLangOf } from '../../lib/super/owner-lang.js';
import { both } from '../../lib/telegram/both.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import { isSafeAutomationSlug } from '../../lib/agents/slot.js';
import {
  conversationKeysFromEnv,
  findQuoteTurn,
  occasion,
  readOwnerTurns,
  OWNER_WORDS_MAX_AGE_DAYS,
  type OwnerTurnLine,
} from '../../lib/owner-words.js';
import { delegatingKeys, newestTurnFor, resolveOwnerQuotes, resolveOwnerRefs, type QuoteSet } from '../../lib/owner-quote.js';
import { matchRatings, resolveRatingEvidence, type RatingEvidence } from '../../lib/sleep-ratings.js';
import { resolveActivePerson } from '../../lib/people-resolve.js';
import { tokenize } from '../../lib/recall.js';
import { detectRememberIntent } from '../../lib/remember-intent.js';
import {
  AT_TAGS,
  RulesStoreError,
  TEXT_LIMITS,
  containedVaultFile,
  deriveAll,
  deriveRule,
  dropRule,
  editRule,
  ensureMeFile,
  fillTitle,
  isUntitled,
  findRecord,
  foldText,
  headlineFrom,
  keepRule,
  moveRule,
  newEventId,
  newRuleId,
  oneLine,
  personalRulesVisible,
  personalStoreRef,
  projectStoreRef,
  readStore,
  serializeStore,
  supersedeFlags,
  undoRule,
  validateRuleText,
  weeklySayings,
  applyStatusOp,
  eventsOf,
  locateIn,
  memberStoreRef,
  memberStoreRefs,
  visibleStores,
  withStore,
  MEMBER_EDIT_REFUSAL,
  type Actor,
  type MemberGate,
  type MemberStoreRef,
  type RuleLocator,
  type AtTag,
  type RuleBy,
  type RuleEdit,
  judgeHeld,
  type RuleEvent,
  type RuleQuote,
  type RuleRecord,
  type RuleScope,
  type RuleStatus,
  type RuleSupersedes,
  type RuleView,
  type StatusChange,
  type StoreRef,
} from '../../lib/rules-store.js';
import { redactSecrets } from '../../lib/telegram/format.js';
import { judgeRule, learnJudgeEnabled, type JudgeInput, type JudgeOutcome, type RuleVerdict } from '../../lib/learn-judge.js';
import { JOB_REFUSAL, TWIN_REFUSAL, learnNextStep, type NextStep } from '../../lib/learn-next-step.js';
import { deriveChanges, revertEdit, revertedEid, type RuleChange } from '../../lib/rules-store.js';
import { inspectSleepLock, type SleepState } from '../../lib/sleep-consolidation.js';
import { realPath } from '../../lib/real-path.js';
import { fallbackShown } from '../../lib/rules-delivery.js';
import { closedGateLine, ownerWordsSlug, personGate, projectOwnerSlug } from '../../lib/person-gate.js';
import { readMeFile, personStoreRef, undoMove, AGENT_KINDS, isAgentKind } from '../../lib/rules-store.js';
import { ruleAudience } from '../../lib/rule-audience.js';
import { splitPaths, treeText } from '../../lib/memory-paths.js';
import { MEMORY_SEVERITIES, type MemorySeverity } from '../../lib/memory-record.js';
import { bumpMemoryIndexKey } from '../../lib/memory-index.js';
import { placeRecord, type PlaceInput } from '../../lib/memory-place.js';
import { readRuleRecords } from '../../lib/memory-rules-channel.js';

// ─── Context ────────────────────────────────────────────────────────────────

export interface LearnContext {
  /** The vault's `_dream_context`, or null outside one. */
  contextRoot: string | null;
  home: string;
  env: NodeJS.ProcessEnv;
  now: Date;
  /** The ledger (tests inject it); read from `home` when absent. */
  turns?: OwnerTurnLine[];
  /** git `user.email` for a first personal store; read from git when undefined. */
  gitEmail?: string | null;
}

export interface LearnOutcome {
  code: 0 | 1;
  lines: string[];
  id?: string;
  status?: RuleStatus;
  scope?: RuleScope;
}

export interface LearnFlags {
  scope?: string;
  quote?: string[];
  /** His messages the rule comes from, by their `<owner-msg ref>` (`--from`, repeatable): the proof, never stored. */
  from?: string[];
  /** What he asked, distilled into plain words with the full meaning (`--asked`): what the store keeps and shows. */
  asked?: string;
  headline?: string;
  says?: string;
  at?: string;
  same?: string;
  replaces?: string;
  /** A merge: further rules of the same store the new one replaces beside {@link replaces} (`--replaces` repeated). */
  alsoReplaces?: string[];
  new?: boolean;
  supersedes?: string[];
  doc?: string;
  member?: string;
  by?: string;
  /** `--rating <agent>::<run key>` (repeatable, with `--by sleep` only): a rating of his on this
   *  project's scorecard is named evidence for the quotes its note holds (plan puan-hafiza G4). */
  rating?: string[];
  when?: string;
  /**
   * Set by {@link learnJudged}, never a command flag: no judge verdict, so a rule whose words were not
   * typed here is refused instead of proposed (invariant I1: doubt and silence never write a proposal).
   */
  refuseIfProposed?: string;
  // ── Plan kural-yeri decision 13 ──
  /** Event paths (`design/ui`), repeatable; a new record needs them (or `--always`). */
  paths?: string[];
  /** His own always/never rule: one line at session start, its full text on its event. Owner only. */
  always?: boolean;
  /** English slug; derived from the headline when absent. */
  key?: string;
  /** English hint; derived from the paths when absent. */
  loadWhen?: string;
  /** A teammate said it for everyone: a project rule the owner's report offers to move to him. */
  forEveryone?: boolean;
  /** Ids this rule contradicts (the agent's or sleep's judgment); placement decides who wins (C11). */
  contradicts?: string[];
  /** The sleep tagging run writing it. */
  run?: string;
  /**
   * Set by the `learn` command, never a flag: a new record must name its event paths (or `--always`).
   * In-process callers that predate the event tree keep today's behavior.
   */
  requirePaths?: boolean;
}

/** `--scope` as stored: `person-global` (and its alias `me`) is the `me` store; null when unknown. */
export function normalizeScope(scope: string | undefined): RuleScope | undefined | null {
  if (scope === undefined || scope === '') return undefined;
  if (scope === 'me' || scope === 'person-global') return 'me';
  if (scope === 'project' || scope === 'member' || scope === 'person') return scope;
  return null;
}

const SCOPE_REFUSAL = '--scope must be project, person, person-global (alias me) or member';

/** The refusal for an event path this CLI does not know: the tree, one root per line. */
function unknownPathRefusal(unknown: readonly string[]): LearnOutcome {
  return refuse(`unknown event path${unknown.length > 1 ? 's' : ''} ${unknown.map((p) => `"${p}"`).join(', ')}: pass --paths with one of these (a root covers its leaves)`, ...treeText().split('\n'));
}

const NO_GATE_REFUSAL = 'no person passes the person gate on this machine: run `dreamcontext people whoami --set <your slug>` and name your roster email in ~/.dreamcontext/me/me.json, or use --scope person-global';

/**
 * The `at:` tag an older CLI reads for a new tagged rule (decision 13), from its paths: always, an
 * irreversible act, a plan, a report or question to him, a build step. Undefined: delivered by position.
 */
export function derivedAtTag(paths: readonly string[], always: boolean): AtTag | undefined {
  if (always) return 'always';
  const has = (p: string): boolean => paths.some((x) => x === p || x.startsWith(`${p}/`));
  if (has('engineering/release') || has('engineering/payments') || has('communication/team') || has('design/creative')) return 'act';
  if (has('presentation/plan')) return 'plan';
  if (has('presentation/report')) return 'report';
  if (has('communication/owner') || has('communication/question')) return 'ask';
  if (has('engineering/code') || has('engineering/test')) return 'build';
  return undefined;
}

/** Who said the words of a write (decision 6, 7): sleep, the project owner, a teammate, or an agent alone. */
export function speakerOf(ctx: LearnContext, bySleep: boolean, verified: boolean): PlaceInput['speaker'] {
  if (bySleep) return 'sleep';
  if (!ownerProcess(ctx.env) && !verified) return 'agent';
  if (!ctx.contextRoot) return 'owner';
  let active: string | null = null;
  try { active = resolveActivePerson(ctx.contextRoot).slug; } catch { active = null; }
  // The same answer severity reads (ownerWordsSlug): a write placed as his is derived as his.
  const owner = ownerWordsSlug(ctx.contextRoot, ctx.home);
  return !active || !owner || active === owner ? 'owner' : 'teammate';
}

/** Every learn / move / tag write changes what `guide` and the detectors answer: their cache key moves. */
function bumpIndex(ctx: LearnContext): void {
  if (!ctx.contextRoot) return;
  try { bumpMemoryIndexKey(ctx.contextRoot); } catch { /* the index rebuilds on its own next read */ }
}

/** A near-twin: this share of the smaller rule's content terms, and at least two terms, in common. */
export const TWIN_BAR = 0.6;
const TWIN_MIN_SHARED = 2;


function refuse(...lines: string[]): LearnOutcome {
  return { code: 1, lines: lines.map((l, i) => (i === 0 ? `REFUSED: ${l}` : l)) };
}

function actorOf(ctx: LearnContext, by?: RuleBy): Actor & { owner: boolean } {
  const keys = conversationKeysFromEnv(ctx.env);
  const owner = ownerProcess(ctx.env);
  return {
    by: by ?? (owner ? 'owner' : 'agent'),
    conversation: keys[0] ?? '',
    now: ctx.now,
    owner,
  };
}

/** The locator every by-id verb reads (C1): this project, his store where shown, every member store. */
function locator(ctx: LearnContext): RuleLocator {
  return visibleStores(ctx.contextRoot, ctx.home);
}

/** The member a `--scope member` call means, or why not. */
function resolveMember(ctx: LearnContext, flag: string | undefined): { slug: string; scope: 'global' | 'project' } | string {
  const slug = (flag ?? '').trim() || sessionMember(ctx.env, ctx.contextRoot, ctx.home)?.slug || '';
  if (!slug) return '--scope member needs --member <slug> (or run it in that member\'s own session)';
  if (!isSafeAutomationSlug(slug)) return `"${slug}" is not a member slug`;
  const scope = ctx.contextRoot ? memberScope(ctx.contextRoot, slug, ctx.home) : (globalAgentExists(slug, ctx.home) ? 'global' : null);
  if (!scope) return `no member "${slug}" here (\`dreamcontext agents list\`)`;
  return { slug, scope };
}

/**
 * One writer per member (D2): a member's process (its chat, Super, child or run) writes only its own
 * store. A session with no member (the main Super, a plain chat, his shell) may write any member's.
 */
export function ownMemberRefusal(ctx: LearnContext, target: string): string | null {
  const self = sessionMemberSlug(ctx.env);
  if (!self || self === target) return null;
  return `own_member_only: this is ${self}'s session; it writes only ${self}'s rules, not ${target}'s. Tell the Super, which can relay it to ${target}.`;
}

/** The gate facts of a member write (C1): who, and whether his words were typed here. */
function gateOf(ctx: LearnContext, quotes: readonly string[], here: boolean, replacedText?: string): MemberGate {
  return { actor: { owner: ownerProcess(ctx.env) }, quote: { text: quotes.join(' '), here }, ...(replacedText !== undefined ? { replacedText } : {}) };
}

function ledger(ctx: LearnContext): OwnerTurnLine[] {
  if (ctx.turns) return ctx.turns;
  const since = new Date(ctx.now.getTime() - OWNER_WORDS_MAX_AGE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return readOwnerTurns({ home: ctx.home, since });
}

function storeRef(ctx: LearnContext, scope: RuleScope, member?: { slug: string; scope: 'global' | 'project' }, person?: string): StoreRef {
  if (scope === 'me') return personalStoreRef(ctx.home);
  if (scope === 'person') {
    if (!ctx.contextRoot) throw new RulesStoreError('scope person needs a vault: run it inside a project with _dream_context/', 'refused');
    const gate = personGate(ctx.contextRoot, ctx.home);
    if (!gate || (person && person !== gate)) throw new RulesStoreError(NO_GATE_REFUSAL, 'refused');
    return personStoreRef(ctx.contextRoot, gate, ctx.home);
  }
  if (scope === 'member') {
    if (!member) throw new RulesStoreError('scope member needs its member', 'refused');
    return memberStoreRef(member, ctx.contextRoot, ctx.home);
  }
  if (!ctx.contextRoot) throw new RulesStoreError('scope project needs a vault: run it inside a project with _dream_context/', 'refused');
  return projectStoreRef(ctx.contextRoot, ctx.home);
}

// ─── The owner's line ───────────────────────────────────────────────────────

const RECEIPT = both({
  tr: {
    me: 'senin tercihlerin, her projede',
    person: 'sizin tercihiniz, bu projede',
    member: (who: string) => `${who || 'üye'}'nın kuralı, her projede`,
    project: 'bu projenin kuralları',
    again: 'Bu kural zaten vardı, sözün eklendi',
    replaced: (old: string) => ` · eskisinin yerine geçti: "${old}"`,
    saved: 'Kaydedildi',
    undoHint: ' · yanlışsa "geri al" de',
    undoHintMember: ' · yanlışsa geri al de',
    proposed: 'Önerildi',
    ifApproved: ' · onaylarsan geçerli olur',
    ifApprovedReplaces: ' · eskisinin yerine geçecek, onaylarsan geçerli olur',
    undone: (rule: string) => `Geri alınmış bir kural: ${rule} · sözün eklendi, kural kapalı kalıyor`,
    superseded: 'Bu kuralın yerine yenisi geçmişti',
    invalid: (rule: string) => `Kaydedilemedi: ${rule} · kural geçersiz`,
    takenBack: (rule: string) => `Geri alındı: ${rule}`,
    movedBack: (rule: string) => `Geri alındı: ${rule} eski yerine döndü`,
    dropped: (rule: string) => `Atıldı: ${rule}`,
    oldActive: (old: string) => ` · eskisi yeniden geçerli: "${old}"`,
    oldWaits: (old: string) => ` · eskisi yine onayını bekliyor: "${old}"`,
    stillWaits: ' · hâlâ onayını bekliyor',
    fields: { text: 'metni', says: 'tetikleyen sözleri', when: 'ne zaman geçerli olduğu', at_tag: 'yeri', doc: 'belgesi' },
    fieldsChanged: (rule: string, fields: string) => `Güncellendi: ${rule} · ${fields} değişti`,
    reworded: (before: string, after: string) => `Güncellendi: ${before} → ${after}`,
  },
  en: {
    me: 'your preferences, in every project',
    person: 'your preference, in this project',
    member: (who: string) => `${who || 'the member'}'s rule, in every project`,
    project: "this project's rules",
    again: 'This rule was already there, your words were added',
    replaced: (old: string) => ` · it replaced: "${old}"`,
    saved: 'Saved',
    undoHint: ' · if it is wrong, say "undo"',
    undoHintMember: ' · if it is wrong, say undo',
    proposed: 'Suggested',
    ifApproved: ' · it applies once you approve it',
    ifApprovedReplaces: ' · it will replace the old one, once you approve it',
    undone: (rule: string) => `A rule that was undone: ${rule} · your words were added, the rule stays off`,
    superseded: 'A newer rule had replaced this one',
    invalid: (rule: string) => `Not saved: ${rule} · the rule is not valid`,
    takenBack: (rule: string) => `Undone: ${rule}`,
    movedBack: (rule: string) => `Undone: ${rule} is back where it was`,
    dropped: (rule: string) => `Dropped: ${rule}`,
    oldActive: (old: string) => ` · the old one applies again: "${old}"`,
    oldWaits: (old: string) => ` · the old one waits for your approval again: "${old}"`,
    stillWaits: ' · still waits for your approval',
    fields: { text: 'its text', says: 'the words that trigger it', when: 'when it applies', at_tag: 'its place', doc: 'its document' },
    fieldsChanged: (rule: string, fields: string) => `Updated: ${rule} · changed: ${fields}`,
    reworded: (before: string, after: string) => `Updated: ${before} → ${after}`,
  },
});

/** Line 2 of the receipt: his language, no command in it. `undoHint: false` where a button undoes it. */
export function ownerLine(v: RuleView, lang: RoomLang, o: { replaced?: string; memberTitle?: string; undoHint?: boolean } = {}): string {
  const W = RECEIPT[lang];
  const rule = `"${v.headline}"`;
  switch (v.status) {
    case 'active': {
      const where = v.scope === 'me' ? W.me : v.scope === 'person' ? W.person : v.scope === 'member' ? W.member(o.memberTitle || v.member || '') : W.project;
      // He said a rule it already had (`--same`): nothing new was recorded, his words joined it.
      if (saidAgain(v)) return `${W.again}: ${rule} · ${where}`;
      const hint = v.scope === 'member' ? W.undoHintMember : o.undoHint === false ? '' : W.undoHint;
      return `${W.saved}: ${rule} · ${where}${o.replaced ? W.replaced(o.replaced) : ''}${hint}`;
    }
    case 'proposed':
      // D7: a replacement still waiting keeps the old rule in force until his Tut.
      return `${W.proposed}: ${rule}${v.replaces ? W.ifApprovedReplaces : W.ifApproved}`;
    case 'undone':
      return W.undone(rule);
    case 'superseded':
      return `${W.superseded}: ${rule}`;
    default:
      return W.invalid(rule);
  }
}

/** The receipt speaks the owner's language as the project's Super knows it (his rule needs no project). */
const receiptLang = (ctx: LearnContext): RoomLang => ownerLangOf(ctx.contextRoot ? { root: ctx.contextRoot, id: 'main' } : null);

/** His newest words on this rule came after it was made (a `--same`): the rule was already there. */
export function saidAgain(v: RuleView): boolean {
  const last = [...v.sayings].reverse().find((s) => s.text);
  return !!last && !last.creating;
}

function memberTitleOf(ctx: LearnContext, slug: string | undefined): string {
  if (!slug || !ctx.contextRoot) return slug ?? '';
  try { return getAgent(ctx.contextRoot, slug, ctx.home)?.title || slug; } catch { return slug; }
}

function receipt(ctx: LearnContext, v: RuleView, opts: { replaced?: string; notice?: string | null; extra?: string[] } = {}): LearnOutcome {
  // Line 2 is repeated verbatim on Telegram and in a terminal; in the app's chat the agent pastes the
  // `learned` card instead (C9), which reads the record by the id on line 1.
  const lines = [`LEARNED ${v.id} ${v.status} ${v.scope}`, ownerLine(v, receiptLang(ctx), { replaced: opts.replaced, ...(v.scope === 'member' ? { memberTitle: memberTitleOf(ctx, v.member) } : {}) })];
  if (opts.notice) lines.push(opts.notice);
  lines.push(...(opts.extra ?? []));
  return { code: 0, lines, id: v.id, status: v.status, scope: v.scope };
}

/**
 * D9: the member's instruction lines (its prompt and soul) that share the most terms with a new
 * rule, as one notice: when his new word changes such a line, the agent amends it in the same turn.
 */
export function instructionLinesNotice(ctx: LearnContext, slug: string, headline: string, text: string): string | null {
  if (!ctx.contextRoot) return null;
  let agent: ReturnType<typeof getAgent> = null;
  try { agent = getAgent(ctx.contextRoot, slug, ctx.home); } catch { agent = null; }
  if (!agent) return null;
  const want = termSet(headline, text);
  const scored: { line: string; field: string; shared: number }[] = [];
  for (const [field, body] of [['prompt', agent.prompt ?? ''], ['soul', agent.soul ?? '']] as const) {
    for (const raw of body.split(/\n|(?<=[.!?])\s+/)) {
      const line = oneLine(raw);
      if (!line) continue;
      let shared = 0;
      for (const t of new Set(tokenize(line))) if ([...want].some((w) => w === t || (w.length >= 4 && t.length >= 4 && w.slice(0, 4) === t.slice(0, 4)))) shared += 1;
      if (shared > 0) scored.push({ line, field, shared });
    }
  }
  if (scored.length === 0) return null;
  const top = Math.max(...scored.map((x) => x.shared));
  const lines = scored.filter((x) => x.shared === top).slice(0, 3);
  return [
    `Your instruction (${lines.map((l) => l.field).join(', ')}) has a line this rule touches:`,
    ...lines.map((l) => `  "${l.line}"`),
    `If his new word changes it, amend that line in this turn on his words: \`dreamcontext agents edit ${slug} --${lines[0]!.field} "<the new text>" --quote "<a piece of his message, as typed>"\`.`,
  ].join('\n');
}

// ─── Twins ──────────────────────────────────────────────────────────────────

export { TWIN_REFUSAL, JOB_REFUSAL, learnNextStep };

/**
 * The input check every write path runs before the judge (D2): a rule text that is itself a question
 * ("…değil mi?") is never a rule. Trailing quotes and spaces are folded first.
 */
export function learnInputRefusal(rawText: string): LearnOutcome | null {
  const t = oneLine(rawText ?? '').replace(/["'“”‘’«»\s]+$/u, '');
  if (/[?？]$/u.test(t)) return refuse(learnNextStep({ kind: 'question' }));
  return null;
}

function termSet(...parts: string[]): Set<string> {
  return new Set(tokenize(parts.join(' ')));
}

/** How much of the smaller rule the two share (0..1); 0 under {@link TWIN_MIN_SHARED} shared terms. */
export function twinScore(headline: string, text: string, v: RuleView): number {
  const a = termSet(headline, text);
  const b = termSet(v.headline, v.text, ...v.says);
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  if (shared < TWIN_MIN_SHARED) return 0;
  return shared / Math.min(a.size, b.size);
}

// ─── `--supersedes` excerpts ────────────────────────────────────────────────

function supersedesEntry(contextRoot: string, arg: string, ruleText: string): RuleSupersedes {
  const sepAt = arg.indexOf('::');
  const path = sepAt >= 0 ? arg.slice(0, sepAt) : arg;
  const given = sepAt >= 0 ? oneLine(arg.slice(sepAt + 2)) : '';
  const { abs, rel } = containedVaultFile(contextRoot, path);
  const body = readFileSync(abs, 'utf-8');
  if (given) {
    if (!body.replace(/\s+/g, ' ').toLowerCase().includes(given.toLowerCase())) {
      throw new RulesStoreError(`${path} does not contain "${given}"`, 'refused');
    }
    return { path: rel, excerpt: given.slice(0, TEXT_LIMITS.quote) };
  }
  // No excerpt named: the line that shares the most terms with the rule.
  const want = termSet(ruleText);
  let best = '';
  let bestShared = 0;
  for (const line of body.split('\n')) {
    const t = oneLine(line);
    if (!t) continue;
    let shared = 0;
    for (const term of new Set(tokenize(t))) if (want.has(term)) shared += 1;
    if (shared > bestShared) { best = t; bestShared = shared; }
  }
  if (!best) throw new RulesStoreError(`nothing in ${path} reads like this rule: name the text with ${path}::"<excerpt>"`, 'refused');
  return { path: rel, excerpt: best.slice(0, TEXT_LIMITS.quote) };
}

// ─── learn "<text>" ─────────────────────────────────────────────────────────

/**
 * His words as stored: the agent passes them WHOLE and the CLI trims (Doc 2026-11-25: agents cut
 * his words themselves mid-word, "gerçekten öğretmen gibi dü"). Over the limit it ends at a word.
 */
export function cleanQuote(q: string): string {
  const t = redactSecrets(oneLine(q));
  if (t.length <= TEXT_LIMITS.quote) return t;
  const cut = t.slice(0, TEXT_LIMITS.quote - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > TEXT_LIMITS.quote * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-]+$/, '')}…`;
}

/** The quotes as stored, and what the write gate says about them. */
export interface GateResult {
  quotes: RuleQuote[];
  allResolved: boolean;
  /** active: his words typed here (or, for sleep, on two occasions or with "remember"); else proposed. */
  gate: 'active' | 'proposed';
  cited: string[];
  allHere: boolean;
  /** His own words of every turn the sources point at, read from the ledger for the judge: never stored. */
  own: string[];
  /** G4: every quote is held by a named rating's note (sleep's `--rating`): it stands for "typed here". */
  ratingBacked: boolean;
  /** The `--rating` values no quote is held by (refused). */
  uncoveredRatings: string[];
}
/**
 * What a call names his words by (owner 2026-12-17, v3s7civbqy). `asked`: what he asked, distilled
 * by the agent into plain words with the full meaning; it is what the store keeps and shows. `refs`
 * (`--from`, his messages' `<owner-msg ref>`) and `quotes` (`--quote`, a piece of his message as typed)
 * are the proof, read here and never stored once `asked` is given. A bare list is the old call:
 * `--quote` alone, stored as given.
 */
export interface GateSources {
  quotes: readonly string[];
  refs?: readonly string[];
  asked?: string;
}

/** The call's sources, from its flags. */
export function sourcesOf(flags: { quote?: string[]; from?: string[]; asked?: string }): GateSources {
  const asked = flags.asked !== undefined ? oneLine(flags.asked) : '';
  return {
    quotes: (flags.quote ?? []).map(oneLine).filter(Boolean),
    refs: (flags.from ?? []).map(oneLine).filter(Boolean),
    ...(asked ? { asked } : {}),
  };
}

/** True when a call names his words at all (`--asked`, `--from` or `--quote`). */
export function hasSources(src: GateSources): boolean {
  return src.quotes.length > 0 || (src.refs ?? []).length > 0 || !!src.asked;
}

/** The conversation keys a quote must be typed in: this session's plus the Super's that delegated it (D3). */
function gateKeys(ctx: LearnContext): string[] {
  const ownKeys = conversationKeysFromEnv(ctx.env);
  return [...new Set([...ownKeys, ...delegatingKeys(ctx.contextRoot, ownKeys)])];
}

/** The ledger a gate reads: for sleep, only this vault's turns. */
function gateTurns(ctx: LearnContext, bySleep: boolean): OwnerTurnLine[] {
  let turns = ledger(ctx);
  if (bySleep && ctx.contextRoot) {
    const vault = dirname(ctx.contextRoot);
    turns = turns.filter((t) => !t.vault || t.vault === vault || sameRealPath(t.vault, vault));
  }
  return turns;
}

/** Two resolved sets as one, in order. */
function joinSets(a: QuoteSet, b: QuoteSet, keyed: boolean): QuoteSet {
  const quotes = [...a.quotes, ...b.quotes];
  const here = quotes.map((q) => q.here);
  return {
    quotes,
    here,
    allResolved: quotes.length > 0 && quotes.every((q) => q.turn !== null),
    allHere: keyed && quotes.length > 0 && here.every(Boolean),
  };
}

/**
 * The ONE write gate (plan kural-oneri-kok D5a), for `learn`, the `refines` branch and `learn edit`:
 * G1 (an agent's sources resolve to turns typed in this conversation) and sleep's occasions (two
 * occasions, or an explicit "remember"). `prefer`: turns to look past first (a `--same` cites a turn
 * its rule does not cite yet). With `asked`, the store keeps the distilled ask and the turn pointers,
 * never his raw words; an `asked` with no ref or quote points at his newest message here that it
 * shares words with.
 */
export function writeGate(given: readonly string[] | GateSources, ctx: LearnContext, o: { bySleep: boolean; prefer?: ReadonlySet<string>; turns?: OwnerTurnLine[]; ratings?: readonly RatingEvidence[] }): GateResult {
  const src: GateSources = Array.isArray(given) ? { quotes: given as readonly string[] } : given as GateSources;
  const turns = o.turns ?? gateTurns(ctx, o.bySleep);
  const keys = o.bySleep ? [] : gateKeys(ctx);
  let set = resolveOwnerQuotes([...src.quotes], { keys, turns, prefer: o.prefer ?? new Set<string>() });
  if ((src.refs ?? []).length > 0) set = joinSets(set, resolveOwnerRefs(src.refs!, { keys, turns }), keys.length > 0);
  if (set.quotes.length === 0 && src.asked) {
    const t = newestTurnFor(src.asked, { keys, turns });
    set = {
      quotes: [{ text: '', turn: t, here: !!t, occasion: t ? occasion(t) : '' }],
      here: [!!t],
      allResolved: !!t,
      allHere: !!t && keys.length > 0,
    };
  }
  const asked = src.asked ? cleanQuote(src.asked) : '';
  // G4 (plan puan-hafiza): a sleep quote his note on a named rating holds is resolved, before
  // `allResolved`. Its occasion is the ledger turn's when the ledger holds it too, else the rating's own.
  const ratings = o.bySleep ? o.ratings ?? [] : [];
  // Matched as a set (each quote its own rating where one fits), so two ratings with the same words
  // stay two occasions and the flags' order never decides.
  const matched = ratings.length ? matchRatings(set.quotes.map((r) => r.text), ratings) : { byQuote: set.quotes.map(() => null), uncovered: [] };
  const byRating = matched.byQuote;
  const occasionOf = (i: number): string => set.quotes[i]!.occasion || byRating[i]?.occasion || '';
  const quotes: RuleQuote[] = set.quotes.map((r, i) => ({
    text: asked || cleanQuote(r.text),
    // A rating-held quote with no ledger turn cites the rating itself.
    turn: r.turn?.turn ?? byRating[i]?.cite ?? '',
    via: r.turn?.via ?? (byRating[i] ? 'rating' : ''),
    occasion: occasionOf(i),
  }));
  const allResolved = set.quotes.length > 0 && set.quotes.every((r, i) => r.turn !== null || byRating[i] !== null);
  const ratingBacked = ratings.length > 0 && set.quotes.length > 0 && byRating.every((e) => e !== null);
  const uncoveredRatings = matched.uncovered.map((e) => e.ref);
  let gate: 'active' | 'proposed';
  if (o.bySleep) {
    const occasions = new Set(set.quotes.map((_, i) => occasionOf(i)).filter(Boolean));
    const explicit = set.quotes.some((r) => r.turn && detectRememberIntent(r.turn.own));
    gate = allResolved && (occasions.size >= 2 || explicit) ? 'active' : 'proposed';
  } else {
    gate = set.allHere ? 'active' : 'proposed';
  }
  const cited = [...new Set(quotes.map((q) => q.turn).filter(Boolean))];
  const own = [...new Set(set.quotes.map((r) => r.turn?.own ?? '').filter(Boolean))];
  return { quotes, allResolved, gate, cited, allHere: set.allHere, own, ratingBacked, uncoveredRatings };
}

/**
 * `--rating` (G4): each value resolved on this project's scorecard, the layer its subject demands
 * checked (a member's ratings: `--scope member --member <it>`; the Super's: `--scope person`), and
 * only with `--by sleep`. `[]` when none is given; a string is the refusal.
 */
function ratingGateInput(flags: LearnFlags, ctx: LearnContext, turns: readonly OwnerTurnLine[]): RatingEvidence[] | string {
  const values = (flags.rating ?? []).map((v) => v.trim()).filter(Boolean);
  if (values.length === 0) return [];
  if (flags.by !== 'sleep') return '--rating is sleep\'s evidence: it goes with --by sleep only';
  if (!ctx.contextRoot) return '--rating names a rating of this project: run it inside one';
  const r = resolveRatingEvidence(ctx.contextRoot, values, { home: ctx.home, turns });
  if ('error' in r) return r.error;
  const asked = normalizeScope(flags.scope);
  if (r.subject === 'super') { // the Super's own card (scorecard SUPER_SUBJECT)
    if (asked !== 'person') return `--rating of the Super's work writes his person rule: --scope person (not ${flags.scope ?? 'none'})`;
  } else if (asked !== 'member' || (flags.member ?? sessionMemberSlug(ctx.env)) !== r.subject) {
    return `--rating of ${r.subject}'s work writes ${r.subject}'s own rule: --scope member --member ${r.subject}`;
  }
  return r.evidence;
}

export function learn(rawText: string, flags: LearnFlags, ctx: LearnContext): LearnOutcome {
  const askedScope = normalizeScope(flags.scope);
  if (askedScope === null) return refuse(SCOPE_REFUSAL);
  const text = oneLine(rawText ?? '');
  if (!text) return refuse('the rule text is empty');
  const asked = learnInputRefusal(text);
  if (asked) return asked;

  // Event paths (decision 13): unknown ones are refused with the tree; a new record names them.
  const split = splitPaths(flags.paths ?? []);
  if (split.unknown.length > 0) return unknownPathRefusal(split.unknown);
  let paths = split.known;
  const always = flags.always === true;
  if (paths.length === 0 && flags.replaces) {
    // A replacement keeps the event paths of the rule it replaces.
    try {
      const old = locateIn(locator(ctx), flags.replaces, ctx.now);
      if (old) paths = splitPaths(old.view.paths).known;
    } catch { /* no paths to carry */ }
  }
  if (flags.requirePaths && !flags.same && paths.length === 0 && !always) {
    return refuse('a new rule names its event paths: --paths <root/leaf> (repeatable), or --always for his own always/never rule', ...treeText().split('\n'));
  }
  if (askedScope === undefined && paths.length === 0 && !always) return refuse(SCOPE_REFUSAL);
  if (askedScope === undefined && flags.member) return refuse('--member goes with --scope member');

  // No --scope: placement decides (C11), with the words' speaker. --scope given always wins.
  const bySleepEarly = flags.by === 'sleep';
  let placement: ReturnType<typeof placeRecord> | null = null;
  const contradicts = flags.contradicts ?? [];
  // Only a call that needs a person layer or a placement reads the gate and the speaker (a plain
  // `--scope project` call costs what it did).
  let gateSlug: string | null = null;
  if (ctx.contextRoot && (askedScope === 'person' || askedScope === undefined || contradicts.length > 0)) {
    try { gateSlug = personGate(ctx.contextRoot, ctx.home); } catch { gateSlug = null; }
  }
  let scope: RuleScope = askedScope ?? 'project';
  const placeNotes: string[] = [];
  if (askedScope === undefined || always || flags.forEveryone || contradicts.length > 0) {
    let verified = false;
    try { const src = sourcesOf(flags); verified = hasSources(src) && writeGate(src, ctx, { bySleep: bySleepEarly }).allHere; } catch { verified = false; }
    const speaker = speakerOf(ctx, bySleepEarly, verified);
    if (always && !(ownerProcess(ctx.env) || (speaker === 'owner' && verified))) {
      return refuse('--always is only for his own always/never rule, in his words typed here (or at his own shell): leave it out, the rule then arrives on its event');
    }
    let index: ReturnType<typeof readRuleRecords> = [];
    if ((flags.contradicts ?? []).length > 0 && ctx.contextRoot) { try { index = readRuleRecords(ctx.contextRoot, gateSlug, ctx.home); } catch { index = []; } }
    const requested = askedScope === 'me' ? 'person-global' : askedScope;
    placement = placeRecord({
      paths, speaker, text, at: ctx.now.toISOString(),
      ...(flags.forEveryone ? { forEveryone: true } : {}),
      ...(requested ? { requestedScope: requested } : { unsure: true }),
      ...(flags.contradicts?.length ? { contradicts: flags.contradicts } : {}),
      ownerSlug: ctx.contextRoot ? ownerWordsSlug(ctx.contextRoot, ctx.home) : null,
    }, index);
    const placed = placement.scope === 'person-global' ? 'me' : placement.scope;
    scope = askedScope ?? placed;
    if (askedScope === undefined) placeNotes.push(`Placed in the ${placed === 'me' ? 'person-global' : placed} layer (no --scope: decision 6).`);
  }
  // `person` with no gate slug: his person-global layer when me.json names him, else refused.
  if (scope === 'person' && !gateSlug) {
    if (readMeFile(ctx.home)) {
      scope = 'me';
      placeNotes.push('No person passes the gate here: stored in the person-global layer (every project on this Mac). `dreamcontext people whoami --set <your slug>` keeps the next one in this project.');
    } else {
      return refuse(NO_GATE_REFUSAL);
    }
  }

  let member: { slug: string; scope: 'global' | 'project' } | undefined;
  if (scope === 'member') {
    const m = resolveMember(ctx, flags.member);
    if (typeof m === 'string') return refuse(m);
    const own = ownMemberRefusal(ctx, m.slug);
    if (own) return refuse(own);
    member = m;
  } else if (flags.member) {
    return refuse('--member goes with --scope member');
  }

  const pinned = [flags.same, flags.replaces, flags.new ? 'new' : undefined].filter(Boolean);
  if (pinned.length > 1) return refuse('pass only one of --same, --replaces, --new');
  // A merge (`--replaces` repeated): every named rule of this one store leaves force with one write.
  const alsoReplaces = [...new Set((flags.alsoReplaces ?? []).filter((x) => x && x !== flags.replaces))];
  if (alsoReplaces.length > 0 && !flags.replaces) return refuse('--replaces names the rules a merge replaces: give the first one too');
  if (alsoReplaces.length > 0 && scope === 'member') return refuse('a member\'s rule replaces one rule at a time: pass one --replaces <id>');
  if (flags.by !== undefined && flags.by !== 'sleep') return refuse('--by takes only "sleep"');
  const atTag = flags.at as AtTag | undefined;
  if (atTag !== undefined && !AT_TAGS.includes(atTag)) return refuse(`--at must be one of ${AT_TAGS.join(', ')}`);

  const headline = flags.headline !== undefined ? oneLine(flags.headline) : headlineFrom(text);
  const says = flags.says ? flags.says.split('|').map(oneLine).filter(Boolean) : undefined;
  const when = flags.when !== undefined ? oneLine(flags.when) : undefined;
  const bad = validateRuleText({ headline, text, says, when });
  if (bad) return refuse(bad);

  const sources = sourcesOf(flags);
  if (!hasSources(sources)) return refuse('--asked "<what he asked, in plain words>" is required (with --from <his message ref> when you have it): a rule cites what he asked');

  const bySleep = flags.by === 'sleep';
  if (bySleep && !sleepInProgress(ctx)) {
    return refuse('--by sleep is for a sleep run: no sleep is in progress in this vault (`dreamcontext sleep start` holds it)');
  }
  const actor = actorOf(ctx, bySleep ? 'sleep' : undefined);

  let supersedes: RuleSupersedes[] | undefined;
  let doc: string | undefined;
  try {
    if ((flags.supersedes ?? []).length > 0 || flags.doc) {
      if (!ctx.contextRoot) return refuse('--supersedes and --doc name files in a vault: run inside one');
      supersedes = (flags.supersedes ?? []).map((s) => supersedesEntry(ctx.contextRoot!, s, `${headline} ${text}`));
      if (flags.doc) doc = containedVaultFile(ctx.contextRoot, flags.doc).rel;
    }
  } catch (e) {
    return refuse((e as Error).message);
  }

  if (scope === 'me') {
    const email = ctx.gitEmail !== undefined ? ctx.gitEmail
      : readGitIdentity(ctx.contextRoot ? dirname(ctx.contextRoot) : process.cwd()).email;
    // D10: never refused for want of an email; a `local_owner` store says how to add his once.
    if (!ensureMeFile(ctx.home, email)) {
      return refuse('~/.dreamcontext/me is a link: the personal store is refused there');
    }
  }

  // G1: where each quote was typed (the one write gate).
  const turns = gateTurns(ctx, bySleep);
  // G4: sleep's `--rating` names his rating notes as evidence (plan puan-hafiza D6).
  const ratings = ratingGateInput(flags, ctx, turns);
  if (typeof ratings === 'string') return refuse(ratings);
  const resolveQuotes = (prefer: ReadonlySet<string> = new Set<string>()): GateResult => writeGate(sources, ctx, { bySleep, prefer, turns, ratings });
  const base = resolveQuotes();
  if (base.uncoveredRatings.length > 0) {
    return refuse(`--rating ${base.uncoveredRatings.join(', ')}: no --quote is held by its note (quote his words from that rating, verbatim)`);
  }
  // A member gate reads his words themselves (from the ledger), never the distilled ask alone.
  const gateWords = base.own.length ? base.own : [...sources.quotes]; // never the agent's own `--asked`: only his words (or a rating note holding them) clear the member gate
  // D3: sleep's one occasion waits for the next sleep (a `--same` still joins his words to its rule).
  if (bySleep && base.gate === 'proposed' && !flags.same) return refuse(learnNextStep({ kind: 'sleep-one' }));
  // I1: no judge verdict and an AGENT's quote not typed here: nothing is recorded, never a proposal.
  // His own shell is no agent: it stores as before (waiting for his Tut), never refused (AC-A2).
  if (flags.refuseIfProposed !== undefined && base.gate === 'proposed' && !flags.same && !(ownerProcess(ctx.env) && !bySleep)) {
    return refuse(learnNextStep({ kind: 'no-judge-unverified', cause: flags.refuseIfProposed || undefined }));
  }

  let ref: StoreRef;
  const personSlug = scope === 'person' ? gateSlug : null;
  try { ref = storeRef(ctx, scope, member, personSlug ?? undefined); } catch (e) { return refuse((e as Error).message); }
  let person = '';
  if (ctx.contextRoot) { try { person = resolveActivePerson(ctx.contextRoot).slug ?? ''; } catch { person = ''; } }

  // D11: a twin in ANOTHER visible store is refused with its id and scope (never a twin across stores).
  // A `--replaces` may name a rule of another store: it is read there first (gate (a) reads its text).
  let crossReplace: { ref: StoreRef; view: RuleView } | null = null;
  try {
    const others = locator(ctx).refs().filter((r) => r.file !== ref.file && (r.scope !== 'me' || !ctx.contextRoot || personalRulesVisible(ctx.contextRoot, ctx.home).visible));
    if (flags.replaces && !findRecord(readStore(ref), flags.replaces)) {
      for (const o of others) {
        const rec = findRecord(readStore(o), flags.replaces);
        if (rec && !deriveRule(rec, ctx.now).moved_to) { crossReplace = { ref: o, view: deriveRule(rec, ctx.now) }; break; }
      }
      if (crossReplace && alsoReplaces.length > 0) {
        return refuse(`a merge replaces rules of one store: ${flags.replaces} is a ${crossReplace.ref.scope} rule. Move it here first: \`dreamcontext learn edit ${flags.replaces} --scope ${scope}\` (keeps its id and his words), then merge.`);
      }
      if (crossReplace?.ref.scope === 'member') {
        const own = ownMemberRefusal(ctx, crossReplace.ref.member!.slug);
        if (own) return refuse(own);
      }
      // An agent never narrows a rule every agent follows (his `me` or the project's) into one
      // member's: that is his own shell's move. He said it again, or it is for this member only.
      if (crossReplace && crossReplace.ref.scope !== 'member' && scope === 'member' && !ownerProcess(ctx.env)) {
        const v = crossReplace.view;
        return refuse(
          `${v.id} is a ${v.scope} rule every agent follows; a member's rule never replaces it. He said it again: --scope ${v.scope} --same ${v.id}. His word is for this member only: --new (it rides beside it). It changes for everyone: --scope ${v.scope} --replaces ${v.id}.`,
        );
      }
      // Never across scopes (owner 2026-11-25, 6wb2y5khff: a `me` rule replaced by a `project` one
      // narrowed it to one project). His own shell may still move a rule's scope.
      if (crossReplace && crossReplace.ref.scope !== scope && !ownerProcess(ctx.env)) {
        const v = crossReplace.view;
        return refuse(
          `${v.id} is a ${v.scope === 'me' ? 'personal (me)' : v.scope} rule; a ${scope} rule never replaces it (never across scopes). He reminded you of it: --scope ${v.scope} --same ${v.id}. A narrower case for ${scope === 'me' ? 'him' : 'this ' + scope}: --new (it rides beside it). His word changes it everywhere: --scope ${v.scope} --replaces ${v.id}.`,
        );
      }
    }
    if (!flags.new && !flags.same && !flags.replaces) {
      const visibleOthers = others.filter((o) => o.scope !== 'member' || o.member?.slug === member?.slug || scope !== 'member');
      const twins: string[] = [];
      for (const o of visibleOthers) {
        if (o.scope === 'member' && o.member?.slug !== member?.slug) continue;
        for (const v of deriveAll(readStore(o), ctx.now)) {
          if ((v.status === 'active' || v.status === 'proposed') && !v.moved_to && twinScore(headline, text, v) >= TWIN_BAR) {
            twins.push(`  ${v.id}  ${v.status}  ${v.scope}${v.member ? ` (${v.member})` : ''}  "${v.headline}"`);
          }
        }
      }
      if (twins.length > 0) {
        return refuse(
          `this reads like a rule already stored in another store. He reminded you of it, scolded you for breaking it or said it in other words: --same <id> with that rule's --scope (his words join it; it stays in force where it is). A different rule: --new${scope === 'member' ? '. --replaces <id> only for a rule of this member\'s own store' : '. --replaces <id> only of a rule in this same scope, when his new word changes or contradicts what it says'}. Never narrow a rule to this job.`,
          ...twins,
        );
      }
    }
  } catch (e) {
    return storeFailure(e);
  }

  type Out = { outcome?: LearnOutcome; rec?: RuleRecord; replaced?: string };
  let done: { result: Out; notice: string | null; gated: { id: string; reason: string }[] };
  const body = (store: ReturnType<typeof readStore>): { result: Out; changed: boolean } => {
    const views = store.rules.map((r) => ({ rec: r, v: deriveRule(r, ctx.now) }));
    const sameTarget = flags.same ? findRecord(store, flags.same) : undefined;
    const { quotes, allResolved, gate, cited } = sameTarget
      ? resolveQuotes(new Set(deriveRule(sameTarget, ctx.now).cited_turns))
      : base;
    const stamp = (): Pick<RuleEvent, 'eid' | 'at' | 'by' | 'conversation'> => ({
      eid: newEventId(), at: ctx.now.toISOString(), by: actor.by, conversation: actor.conversation,
    });
    const noop = (rec: RuleRecord): { result: Out; changed: boolean } => ({ result: { rec }, changed: false });

    // D5d: a sleep run never learns again from sayings he undid.
    if (bySleep && cited.length > 0) {
      const held = views.find(({ v }) => v.status === 'undone' && !v.moved_to && cited.some((t) => v.cited_turns.includes(t)));
      if (held) return { result: { outcome: refuse(`he undid ${held.v.id} ("${held.v.headline}"), which cites the same words`) }, changed: false };
    }

    // (1) The same cited turns with the same text: the first receipt.
    const sameText = (v: RuleView, rec: RuleRecord): boolean => {
      const first = eventsOf(rec).find((e) => e.op === 'create' || e.op === 'replace');
      return foldText(v.text) === foldText(text) || (!!first?.text && foldText(first.text) === foldText(text));
    };
    for (const { rec, v } of views) {
      if (v.moved_to) continue;
      const creatingTurns = [...new Set(v.sayings.filter((s) => s.creating && s.turn).map((s) => s.turn))];
      const sameTurns = cited.length > 0
        ? creatingTurns.length === cited.length && cited.every((t) => creatingTurns.includes(t))
        : creatingTurns.length === 0;
      if (sameTurns && sameText(v, rec)) {
        if (v.status === 'undone') return { result: { outcome: refuse(`he undid ${v.id} ("${v.headline}")`) }, changed: false };
        if (v.status === 'proposed' && gate === 'active' && !judgeHeld(rec)) {
          rec.events.push({ ...stamp(), op: 'same', status: 'active', quotes });
          return { result: { rec }, changed: true };
        }
        return noop(rec);
      }
    }

    // (2) Every quote resolves to turns an existing record already cites, and the text is its twin: it IS that record.
    if (allResolved && cited.length > 0) {
      for (const { rec, v } of views) {
        if (v.moved_to) continue;
        if (!cited.every((t) => v.cited_turns.includes(t))) continue;
        if (twinScore(headline, text, v) < TWIN_BAR) continue;
        if (v.status === 'undone') return { result: { outcome: refuse(`he undid ${v.id} ("${v.headline}"), which cites the same words`) }, changed: false };
        if (v.status === 'proposed' && gate === 'active' && !judgeHeld(rec)) {
          rec.events.push({ ...stamp(), op: 'same', status: 'active', quotes });
          return { result: { rec }, changed: true };
        }
        return noop(rec);
      }
    }

    if (flags.same) {
      const rec = findRecord(store, flags.same);
      if (!rec) return { result: { outcome: refuse(`no rule ${flags.same} in the ${scope} store${member ? ` of ${member.slug}` : ''}`) }, changed: false };
      const target = deriveRule(rec, ctx.now);
      if (target.moved_to) return { result: { outcome: refuse(`${rec.id} moved to the ${target.moved_to} store`) }, changed: false };
      // Every quote already one of its sayings: a retry, nothing new.
      if (allResolved && cited.every((t) => target.cited_turns.includes(t))) return noop(rec);
      rec.events.push({ ...stamp(), op: 'same', status: gate, quotes });
      return { result: { rec }, changed: true };
    }

    const tagAt = atTag ?? derivedAtTag(paths, always);
    // Only a rule in force supersedes another (C11): a proposed write records the clash as `contradicts`
    // and keeps the ids for his keep (rules-store supersedeReplaced), as a waiting --replaces does.
    const placedLinks = placement && placement.links.length
      ? (gate === 'active' ? placement.links : placement.links.map((l) => (l.kind === 'supersedes' ? { kind: 'contradicts' as const, id: l.id } : l)))
      : [];
    const pendingSupersedes = placement && gate !== 'active' ? placement.supersedes : [];
    const create = (op: 'create' | 'replace', refId?: string, also?: string[]): RuleRecord => ({
      id: newRuleId(),
      scope,
      ...(member ? { member: member.slug } : {}),
      ...(scope === 'person' && personSlug ? { person: personSlug } : {}),
      created: { at: ctx.now.toISOString(), by: actor.by, person },
      events: [{
        ...stamp(),
        op,
        status: gate,
        headline,
        text,
        ...(says ? { says } : {}),
        ...(when ? { when } : {}),
        ...(tagAt ? { at_tag: tagAt } : {}),
        ...(paths.length ? { paths } : {}),
        ...(always ? { always: true } : {}),
        ...(flags.key ? { key: oneLine(flags.key).slice(0, 80) } : {}),
        ...(flags.loadWhen ? { loadWhen: oneLine(flags.loadWhen).slice(0, TEXT_LIMITS.phrase) } : {}),
        ...(placedLinks.length ? { links: placedLinks } : {}),
        ...(pendingSupersedes.length ? { pending_supersedes: pendingSupersedes } : {}),
        ...(flags.run ? { run: flags.run } : {}),
        ...(scope === 'person' && personSlug ? { person: personSlug } : {}),
        ...(doc ? { doc } : {}),
        ...(supersedes && supersedes.length ? { supersedes } : {}),
        quotes,
        ...(refId ? { ref: refId } : {}),
        ...(also && also.length ? { also } : {}),
      }],
    });

    if (flags.replaces) {
      if (crossReplace) {
        // The new record here; the supersede in the old store after this write lands (never nested).
        if (crossReplace.view.status === 'superseded') return { result: { outcome: refuse(`${crossReplace.view.id} was already replaced by ${crossReplace.view.superseded_by}: replace that one`) }, changed: false };
        const rec = create('replace', crossReplace.view.id);
        store.rules.push(rec);
        return { result: { rec, replaced: crossReplace.view.headline }, changed: true };
      }
      const old = findRecord(store, flags.replaces);
      if (!old) return { result: { outcome: refuse(`no rule ${flags.replaces} in any store here`) }, changed: false };
      // A merge: every further named rule is a live rule of THIS store (checked before any change: all or none).
      const more: RuleRecord[] = [];
      for (const id of alsoReplaces) {
        const r = findRecord(store, id);
        const rv = r ? deriveRule(r, ctx.now) : null;
        if (!r || !rv || rv.moved_to) return { result: { outcome: refuse(`a merge replaces rules of one store: ${id} is not a rule of the ${scope} store. Move it here first: \`dreamcontext learn edit ${id} --scope ${scope}\` (keeps its id and his words), then merge.`) }, changed: false };
        if (rv.status !== 'active' && rv.status !== 'proposed') return { result: { outcome: refuse(`${id} is ${rv.status}${rv.superseded_by ? ` (replaced by ${rv.superseded_by})` : ''}: a merge names live rules only`) }, changed: false };
        more.push(r);
      }
      const named = new Set([old.id, ...more.map((r) => r.id)]);
      // The twin check runs on a --replaces too: another live rule that already says this is his reminder of IT.
      const others = views.filter(({ rec, v }) => !named.has(rec.id) && (v.status === 'active' || v.status === 'proposed') && !v.moved_to && twinScore(headline, text, v) >= TWIN_BAR);
      if (others.length > 0) {
        return { result: { outcome: refuse(`${TWIN_REFUSAL} It replaces ${[...named].join(', ')}, but another stored rule already reads like it:`, ...others.map(({ v }) => `  ${v.id}  ${v.status}  "${v.headline}"`)) }, changed: false };
      }
      const ov = deriveRule(old, ctx.now);
      const replacedLine = [ov.headline, ...more.map((r) => deriveRule(r, ctx.now).headline)].join(' + ');
      const rec = create('replace', old.id, more.map((r) => r.id));
      // Waiting for his card (the gate or the judge held it): the old rule stays in force; his keep
      // supersedes it then (rules-store supersedeReplaced), exactly as the member and cross-store paths do.
      if (eventsOf(rec)[0]?.status === 'proposed') {
        if (ov.status === 'superseded') return { result: { outcome: refuse(`${old.id} was already replaced by ${ov.superseded_by}: replace that one`) }, changed: false };
        store.rules.push(rec);
        return { result: { rec, replaced: replacedLine }, changed: true };
      }
      // The one place that decides status (rules-store applyStatusOp): it refuses a rule already
      // replaced or moved, and a later undo gives the old rule back the status it had, never more.
      // A merge supersedes every named rule in this same write; one refusal and nothing is written.
      for (const id of named) {
        const step = applyStatusOp(store, id, 'supersede', actor, { ref: rec.id, scope });
        if (!step.ok) return { result: { outcome: refuse(step.reason) }, changed: false };
      }
      store.rules.push(rec);
      return { result: { rec, replaced: replacedLine }, changed: true };
    }

    if (!flags.new) {
      const twins = views
        .filter(({ v }) => (v.status === 'active' || v.status === 'proposed') && twinScore(headline, text, v) >= TWIN_BAR)
        .map(({ v }) => v);
      if (twins.length > 0) {
        return {
          result: {
            outcome: refuse(
              TWIN_REFUSAL,
              ...twins.map((v) => `  ${v.id}  ${v.status}  "${v.headline}"`),
            ),
          },
          changed: false,
        };
      }
    }

    const rec = create('create');
    store.rules.push(rec);
    return { result: { rec }, changed: true };
  };
  try {
    if (member) {
      // The ignore entry exists before the first write of a project member's store (D1, SG5).
      // His verbatim quotes never land in a file git could sync: no ignore entry, no write.
      if (member.scope === 'project' && ctx.contextRoot) { try { ensureAgentsGitignore(ctx.contextRoot); } catch (e) { return refuse(`the member rules file cannot be kept out of git (${(e as Error).message}): nothing was written`); } }
      const replacedText = crossReplace ? crossReplace.view.text : flags.replaces ? (() => {
        const r = findRecord(readStore(ref), flags.replaces!);
        return r ? deriveRule(r, ctx.now).text : '';
      })() : undefined;
      done = withStore<Out>(ref as MemberStoreRef, body, { now: ctx.now, gate: gateOf(ctx, gateWords, base.allHere || base.ratingBacked, replacedText) });
    } else {
      done = withStore<Out>(ref, body, { now: ctx.now });
    }
  } catch (e) {
    return storeFailure(e);
  }

  if (done.result.outcome) return done.result.outcome;
  const view = deriveRule(done.result.rec!, ctx.now);
  const extra: string[] = done.gated.filter((g) => g.id === view.id).map((g) => `Proposed, not in force: ${g.reason}.`);

  // The cross-store supersede, in the old rule's own store (D11). If it fails, the old rule stays
  // active beside the new one and the receipt says so: nothing is lost.
  // A replacement still waiting for his card leaves the old rule in force: his keep supersedes it.
  if (crossReplace && done.result.rec && view.status === 'proposed') {
    extra.push(`The rule it replaces (${crossReplace.view.id}) stays in force until his card keeps this one.`);
  } else if (crossReplace && done.result.rec && view.status === 'active') {
    try {
      const fn = (store: ReturnType<typeof readStore>): { result: string | null; changed: boolean } => {
        const step = applyStatusOp(store, crossReplace!.view.id, 'supersede', actor, { ref: view.id, scope: crossReplace!.ref.scope });
        return { result: step.ok ? null : step.reason, changed: step.ok };
      };
      const r = crossReplace.ref.scope === 'member'
        ? withStore<string | null>(crossReplace.ref as MemberStoreRef, fn, { now: ctx.now, gate: gateOf(ctx, gateWords, base.allHere || base.ratingBacked) })
        : withStore<string | null>(crossReplace.ref, fn, { now: ctx.now });
      if (r.result) extra.push(`The old rule ${crossReplace.view.id} (${crossReplace.ref.scope}) is still active beside this one: ${r.result}.`);
      else extra.push(`It replaces ${crossReplace.view.id} of the ${crossReplace.ref.scope === 'me' ? 'personal' : crossReplace.ref.scope} store.`);
    } catch (e) {
      extra.push(`The old rule ${crossReplace.view.id} (${crossReplace.ref.scope}) is still active beside this one: ${(e as Error).message}.`);
    }
  } else if (view.status === 'proposed' && view.replaces && view.also_replaces.length > 0) {
    extra.push(`The rules it replaces (${[view.replaces, ...view.also_replaces].join(', ')}) stay in force until his card keeps this one.`);
  } else if (view.status === 'proposed' && view.replaces) {
    extra.push(`The rule it replaces (${view.replaces}) stays in force until his card keeps this one.`);
  }
  if (member && (view.status === 'active' || view.status === 'proposed')) {
    const n = instructionLinesNotice(ctx, member.slug, view.headline, view.text);
    if (n) extra.push(n);
  }
  if (!flags.same) extra.push(...nearestLines(ctx, view.id, headline, text, scope, member));
  if (!flags.same && done.result.rec && placement) extra.push(...placementLines(ctx, view, ref, placement, actor));
  extra.unshift(...placeNotes);
  bumpIndex(ctx);
  return receipt(ctx, placement?.supersededBy ? deriveRuleFresh(ref, view) : view, { replaced: done.result.replaced, notice: done.notice, extra });
}

/** The "Kişiye taşı" offer line of a teammate's "for everyone" rule (C11). */
function moveOfferLine(ctx: LearnContext, view: RuleView): string {
  const owner = ctx.contextRoot ? projectOwnerSlug(ctx.contextRoot) : null;
  return `MOVE-TO-PERSON-OFFER ${view.id}${owner ? ` person:${owner}` : ''}: a teammate said it for everyone; the owner's next sleep report offers "Kişiye taşı" (\`dreamcontext learn move ${view.id} --to person\`, on his machine).`;
}

/** The view as it stands after the placement writes (a record placed as the loser is superseded now). */
function deriveRuleFresh(ref: StoreRef, v: RuleView): RuleView {
  try {
    const rec = findRecord(readStore(ref), v.id);
    return rec ? deriveRule(rec) : v;
  } catch { return v; }
}

/**
 * After a write placed by {@link placeRecord} (C11): the records it wins over are superseded in their
 * own stores; a record that loses is written superseded by the winner; a teammate's "for everyone"
 * rule is named for the owner's report ("Kişiye taşı"). One line each; nothing waits for a yes.
 * Only a rule in force (`active`: his verified words) supersedes another: a proposed one leaves them in
 * force until his keep (rules-store supersedeReplaced reads its `pending_supersedes`).
 */
function placementLines(ctx: LearnContext, view: RuleView, ref: StoreRef, placement: ReturnType<typeof placeRecord>, actor: Actor): string[] {
  const out: string[] = [];
  if (view.status === 'proposed') {
    if (placement.supersedes.length > 0) out.push(`It contradicts ${placement.supersedes.join(', ')}, which stay${placement.supersedes.length === 1 ? 's' : ''} in force until his card keeps this one.`);
    if (placement.moveToPersonOffer) out.push(moveOfferLine(ctx, view));
    return out;
  }
  if (view.status !== 'active') return out;
  for (const old of placement.supersedes) {
    try {
      const found = locateIn(locator(ctx), old, ctx.now);
      if (!found || found.view.status !== 'active') continue;
      const fn = (store: ReturnType<typeof readStore>): { result: string | null; changed: boolean } => {
        const step = applyStatusOp(store, old, 'supersede', actor, { ref: view.id, scope: found.ref.scope });
        return { result: step.ok ? null : step.reason, changed: step.ok };
      };
      const r = found.ref.scope === 'member'
        ? withStore<string | null>(found.ref as MemberStoreRef, fn, { now: ctx.now, gate: { actor: { owner: false }, quote: { text: '', here: false } } })
        : withStore<string | null>(found.ref, fn, { now: ctx.now });
      out.push(r.result ? `${old} stays active beside it: ${r.result}.` : `It supersedes ${old} (contradicting rule; the sleep report lists it with Undo).`);
    } catch (e) { out.push(`${old} stays active beside it: ${(e as Error).message}.`); }
  }
  if (placement.supersededBy) {
    try {
      withStore<null>(ref, (store) => {
        const step = applyStatusOp(store, view.id, 'supersede', actor, { ref: placement.supersededBy, scope: ref.scope });
        return { result: null, changed: step.ok };
      }, { now: ctx.now });
      out.push(`${placement.supersededBy} wins over it (decisions 6, 7): stored superseded, the sleep report lists it with Undo.`);
    } catch (e) { out.push(`It could not be marked superseded by ${placement.supersededBy}: ${(e as Error).message}.`); }
  }
  if (placement.moveToPersonOffer) out.push(moveOfferLine(ctx, view));
  return out;
}

/** Content terms with a 4-letter stem, so Turkish suffixes still meet ("yayına" / "yayınlanan"). */
function stems(s: string): Set<string> {
  return new Set(tokenize(s).map((t) => (t.length > 4 ? t.slice(0, 4) : t)));
}

/**
 * The live rules nearest a text, by shared stems (D, Doc 2026-11-25): the agent sees only 60-char
 * headlines in its snapshot, so every learn call shows the 3 nearest in FULL. A twin it missed is
 * then in front of it; the fix is `--same <id>` (his words join it), never a second rule.
 */
export function nearestRules(ctx: LearnContext, headline: string, text: string, scope: RuleScope, member?: { slug: string }, exclude = ''): RuleView[] {
  const want = stems(`${headline} ${text}`);
  const scored: { v: RuleView; s: number }[] = [];
  const seen = new Set<string>();
  for (const v of judgeStoreViews(ctx, scope, member)) {
    if (v.id === exclude || seen.has(v.id)) continue;
    seen.add(v.id);
    const have = stems(`${v.text} ${v.says.join(' ')}`);
    let shared = 0;
    for (const t of want) if (have.has(t)) shared += 1;
    if (shared > 0) scored.push({ v, s: shared / Math.max(1, Math.min(want.size, have.size)) });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, 3).map((x) => x.v);
}

function nearestLines(ctx: LearnContext, id: string, headline: string, text: string, scope: RuleScope, member?: { slug: string }): string[] {
  let near: RuleView[];
  try { near = nearestRules(ctx, headline, text, scope, member, id); } catch { return []; }
  if (near.length === 0) return [];
  return [
    'Nearest stored rules (full text). If one already says this, he reminded you of it: `dreamcontext learn undo ' + id + '` and `--same <that id>` instead:',
    ...near.map((v) => `  ${v.id}  ${v.scope}${v.member ? ` (${v.member})` : ''}  ${v.status}  ${v.text}`),
  ];
}

/**
 * Every live rule a new one of `scope` sits beside: its own store, his personal store where this
 * vault shows it, the project's, and (for a member rule, or in a member's session) that member's own.
 */
export function judgeStoreViews(ctx: LearnContext, scope: RuleScope, member?: { slug: string }): RuleView[] {
  const own = member?.slug ?? sessionMemberSlug(ctx.env) ?? '';
  const out: RuleView[] = [];
  for (const r of locator(ctx).refs()) {
    if (r.scope === 'member' && r.member?.slug !== own) continue;
    if (r.scope === 'me' && ctx.contextRoot && !personalRulesVisible(ctx.contextRoot, ctx.home).visible && scope !== 'me') continue;
    let views: RuleView[];
    try { views = deriveAll(readStore(r), ctx.now); } catch { continue; }
    for (const v of views) if ((v.status === 'active' || v.status === 'proposed') && !v.moved_to) out.push(v);
  }
  return out;
}

// ─── The judge (Doc 2026-11-25, §4 b; plan kural-oneri-kok 2026-12-04) ──────

/**
 * What the judge's verdict does to the agent's call: new flags, a refusal, or (for `refines` of a rule
 * in the call's own scope) the improve step, which {@link learnJudged} prints after the write gate.
 */
export type VerdictStep = { flags: LearnFlags; lines: string[] } | { refuse: LearnOutcome } | { refine: RuleView };

/**
 * The one place a verdict meets the agent's flags (C-apply). Invariant I1: an unsure verdict never
 * writes, whatever the kind (owner 2026-12-04: "kural değil ki bu"); its refusal never repeats the
 * flag the agent used. Sure: `same` turns the call into `--same <id>` in that rule's own store; `job`
 * refuses; `replaces` goes on only as the agent's own `--replaces <that id>`; `refines` of a rule in
 * the same scope (not a member's) is an improvement in place, anything else rides beside as `--new`;
 * `new` on a `--replaces` the judge finds unrelated refuses.
 */
export function applyVerdict(flags: LearnFlags, verdict: RuleVerdict, rules: readonly RuleView[], explicit = false): VerdictStep {
  const byId = new Map(rules.map((r) => [r.id, r]));
  const target = verdict.id ? byId.get(verdict.id) : undefined;
  const no = (step: NextStep): VerdictStep => ({ refuse: refuse(learnNextStep(step)) });
  // A merge (`--replaces` repeated): a sure verdict that names ANY of the merged rules (a reminder of
  // one, a change of one, a detail of one) is what a merge is; the call goes on as given.
  const merged = flags.replaces && (flags.alsoReplaces ?? []).length > 0 ? new Set([flags.replaces, ...flags.alsoReplaces!]) : null;
  if (verdict.sure && merged && target && merged.has(target.id) && (verdict.kind === 'same' || verdict.kind === 'replaces' || verdict.kind === 'refines')) {
    return { flags, lines: [] };
  }
  // His explicit ask for a rule: an unsure verdict, or a "job" one, never drops it. The call goes on
  // as the agent gave it (its own --same/--replaces/--new), through the term check and the write gate.
  if (explicit && (!verdict.sure || verdict.kind === 'job')) return { flags, lines: [] };
  if (!verdict.sure) {
    // A twin he may have said again: name it, unless that IS the flag used (a --same never reaches the judge).
    if (verdict.kind === 'same' && target) return no({ kind: 'unsure', twin: target });
    if (verdict.kind === 'replaces' && target && !flags.replaces) return no({ kind: 'unsure-changes', rule: target });
    return no({ kind: 'unsure' });
  }
  switch (verdict.kind) {
    case 'job':
      return no({ kind: 'job' });
    case 'same': {
      if (!target) return no({ kind: 'unsure' });
      const named = `${target.id} (${target.scope}${target.member ? ` ${target.member}` : ''}): "${target.text}"`;
      const next: LearnFlags = { ...flags, same: target.id, replaces: undefined, alsoReplaces: undefined, new: undefined, scope: target.scope, member: target.scope === 'member' ? target.member : undefined };
      return { flags: next, lines: [`Judged a reminder of ${named}: recorded as --same ${target.id}, his words joined it. Tell him: this rule was already there, his words are added. Then do what his words ask for this job.`] };
    }
    case 'replaces': {
      if (!target) return no({ kind: 'unsure' });
      if (flags.replaces === target.id) return { flags, lines: [] };
      if (flags.replaces) return no({ kind: 'replaces-other', rule: target, flagScope: flags.scope as RuleScope, given: flags.replaces });
      return no({ kind: 'replaces-flagless', rule: target, flagScope: flags.scope as RuleScope });
    }
    case 'refines': {
      if (!target) return { flags: { ...flags, new: flags.replaces ? undefined : true }, lines: [] };
      if (target.scope === flags.scope && target.scope !== 'member') return { refine: target };
      // A broader rule (his `me` from a project call) or a member's: the detail rides beside it, in the call's own scope.
      if (flags.replaces === target.id) return no({ kind: 'refine-replaces', rule: target });
      return { flags: { ...flags, new: flags.replaces ? undefined : true }, lines: [] };
    }
    case 'new':
      if (flags.replaces) return no({ kind: 'new-unrelated', given: flags.replaces });
      return { flags, lines: [] };
  }
}

/** At most this much of one of his messages reaches the judge (a long dictation keeps its start). */
const JUDGE_WORDS_MAX = 1500;

/** The judge for one call (tests inject one). */
export type LearnJudgeFn = (input: JudgeInput) => Promise<JudgeOutcome>;

/**
 * `learn` with the judge in front (the command's path; `learn` itself stays the synchronous core
 * every test and in-process caller uses). The judge runs on every flagless, `--new` and `--replaces`
 * call; `--same` is already the answer it would give. No verdict (judge down, off, a member that does
 * not resolve, a store that cannot be read): his words typed here go on with the term check; words
 * not found here record nothing (I1).
 */
export async function learnJudged(rawText: string, given: LearnFlags, ctx: LearnContext, judge: LearnJudgeFn | null = judgeRule): Promise<LearnOutcome> {
  // `person-global` is the `me` store; with no --scope (placement) the judge reads it as a project rule.
  const norm = normalizeScope(given.scope);
  const flags: LearnFlags = norm === 'me' ? { ...given, scope: 'me' } : given;
  const scope = norm === 'person' ? 'me' : norm === undefined && (given.paths ?? []).length > 0 ? 'project' : flags.scope;
  const text = oneLine(rawText ?? '');
  const asked = text ? learnInputRefusal(text) : null;
  if (asked) return asked;
  const sources = sourcesOf(flags);
  const silent = (cause: string): LearnOutcome => learn(rawText, { ...flags, refuseIfProposed: cause }, ctx);
  if (flags.same || !text || !hasSources(sources) || (scope !== 'me' && scope !== 'project' && scope !== 'member')) {
    return learn(rawText, flags, ctx);
  }
  // The judge reads his own words where they are (the ledger turns the call points at), read now and
  // never stored; the agent's distilled ask rides beside them.
  let pointed: GateResult | null = null;
  try { pointed = writeGate(sources, ctx, { bySleep: flags.by === 'sleep' }); } catch { pointed = null; }
  const words = (pointed?.own.length ? pointed.own.map((w) => w.slice(0, JUDGE_WORDS_MAX)) : sources.quotes).map((q) => redactSecrets(oneLine(q))).filter(Boolean);
  if (words.length === 0 && sources.asked) words.push(redactSecrets(sources.asked));
  // He asked for a standing rule in so many words ("make this a rule", "never again", "kural olarak
  // yap", "bir daha yapma"), or his own --always typed here: doubt never refuses it (owner 2026-12-17).
  // Read from his ledger words only (never the agent's own text), and --always only when a --from or
  // --quote proved the message was his, here.
  const proven = ((sources.refs ?? []).length > 0 || sources.quotes.length > 0) && pointed?.allHere === true;
  const explicit = (pointed?.own ?? []).some((w) => detectRememberIntent(w)) || (flags.always === true && proven);
  if (!judge) return silent('');
  if (!learnJudgeEnabled(ctx.env)) return silent('off');
  let member: { slug: string } | undefined;
  if (scope === 'member') {
    const m = resolveMember(ctx, flags.member);
    if (typeof m === 'string') return silent('');
    member = m;
  }
  let rules: RuleView[];
  try { rules = judgeStoreViews(ctx, scope, member); } catch { return silent('store unreadable'); }
  const input: JudgeInput = {
    words,
    ...(sources.asked ? { asked: redactSecrets(sources.asked) } : {}),
    ...(explicit ? { explicit: true } : {}),
    text,
    scope,
    rules: rules.map((v) => ({ id: v.id, scope: v.scope === 'person' ? 'me' as const : v.scope, ...(v.member ? { member: v.member } : {}), status: v.status as 'active' | 'proposed', text: v.text, says: v.says })),
  };
  const out = await judge(input);
  if (!out.verdict) {
    const r = silent(out.cause ?? '');
    return out.cause && r.code === 0 ? { ...r, lines: [...r.lines, `(The rule judge did not answer: ${out.cause}; the term check ran alone.)`] } : r;
  }
  const step = applyVerdict(flags, out.verdict, rules, explicit);
  if ('refuse' in step) return step.refuse;
  if ('refine' in step) {
    // The improve step only when the edit would pass the same gate `learn` applies (D4).
    const bySleep = flags.by === 'sleep';
    if (bySleep && !sleepInProgress(ctx)) return refuse('--by sleep is for a sleep run: no sleep is in progress in this vault (`dreamcontext sleep start` holds it)');
    const refineTurns = gateTurns(ctx, bySleep);
    const refineRatings = ratingGateInput(flags, ctx, refineTurns);
    if (typeof refineRatings === 'string') return refuse(refineRatings);
    const g = writeGate(sourcesOf(flags), ctx, { bySleep, turns: refineTurns, ratings: refineRatings });
    if (bySleep && g.gate === 'proposed') return refuse(learnNextStep({ kind: 'sleep-one' }));
    if (g.gate === 'proposed' && !ownerProcess(ctx.env)) {
      // An agent's words not found here: today's path, beside it, waiting for his word under G1 (a detail never replaces the rule).
      return learn(rawText, { ...flags, replaces: undefined, alsoReplaces: undefined, new: true }, ctx);
    }
    return refuse(learnNextStep({ kind: 'refine', rule: step.refine, bySleep }));
  }
  const r = learn(rawText, step.flags, ctx);
  return r.code === 0 ? { ...r, lines: [...r.lines, ...step.lines] } : r;
}

/**
 * True while a sleep holds this vault's consolidation lock (`sleep start` stamps
 * `state/.sleep.json` `sleep_started_at`, `sleep done` clears it), and the lock is not stale.
 */
export function sleepInProgress(ctx: Pick<LearnContext, 'contextRoot' | 'now'>): boolean {
  if (!ctx.contextRoot) return false;
  const file = join(ctx.contextRoot, 'state', '.sleep.json');
  try {
    if (lstatSync(file).isSymbolicLink()) return false;
    const state = JSON.parse(readFileSync(file, 'utf-8')) as Partial<SleepState>;
    const lock = inspectSleepLock({ sleep_started_at: state.sleep_started_at ?? null } as SleepState, ctx.now.getTime());
    return lock.locked && !lock.stale;
  } catch { return false; }
}

function sameRealPath(a: string, b: string): boolean {
  try { return realPath(a) === realPath(b); } catch { return false; }
}

function storeFailure(e: unknown): LearnOutcome {
  if (e instanceof RulesStoreError && e.code === 'unreadable') {
    return refuse(`${e.message}. Nothing was written; the last good copy is the store's .bak file (in a brain: state/.rules-bak/; an older CLI wrote it beside the store).`, 'store unreadable');
  }
  return refuse((e as Error).message);
}


// ─── Finding a rule by id ───────────────────────────────────────────────────

function refsOf(ctx: LearnContext): StoreRef[] {
  return locator(ctx).refs();
}

/** The store holding `id`, through the one locator (C1): this project, his store, every member store. */
export function locateRule(ctx: LearnContext, id: string): { ref: StoreRef; view: RuleView } | null {
  const found = locateIn(locator(ctx), id, ctx.now);
  return found ? { ref: found.ref, view: found.view } : null;
}

/** Which store, in words, for a receipt read from a session that may not be the rule's own. */
function storeName(ref: StoreRef): string {
  if (ref.scope === 'me') return 'his preferences';
  if (ref.scope === 'person') return `${ref.person ?? 'a person'}'s rules in this project`;
  if (ref.scope === 'member') return `${ref.member?.slug ?? 'a member'}'s rules`;
  return 'this project\'s rules';
}

/** A member store is written only by that member's own process or a session with no member (D2). */
function memberWriteRefusal(ctx: LearnContext, ref: StoreRef): string | null {
  return ref.scope === 'member' && ref.member ? ownMemberRefusal(ctx, ref.member.slug) : null;
}

// ─── undo / keep / drop / edit ──────────────────────────────────────────────

/** What the undo receipt says about the rule it gave back: the status it really has now. */
function restoredLine(v: RuleView, lang: RoomLang): string {
  if (v.status === 'active') return RECEIPT[lang].oldActive(v.headline);
  if (v.status === 'proposed') return RECEIPT[lang].oldWaits(v.headline);
  return '';
}

/** Every rule an undo or a drop gave back, one after the other. */
const restoredLines = (r: { restored?: RuleView; restoredAlso?: RuleView[] }, lang: RoomLang): string =>
  [r.restored, ...(r.restoredAlso ?? [])].map((v) => (v ? restoredLine(v, lang) : '')).join('');

export function learnUndo(id: string, ctx: LearnContext): LearnOutcome {
  try {
    const found = locateRule(ctx, id);
    if (!found) return refuse(`no rule ${id}`);
    const own = memberWriteRefusal(ctx, found.ref);
    if (own) return refuse(own);
    // A moved rule goes back to its old layer (C12; the one helper the card's Undo uses too), never switched off.
    const rec = findRecord(readStore(found.ref), id);
    const back = rec ? undoMove(ctx.contextRoot, found.ref, rec, actorOf(ctx), ctx.home) : null;
    if (back) {
      if (!back.ok) return refuse(back.reason);
      bumpIndex(ctx);
      return { code: 0, lines: [`MOVED-BACK ${id} ${back.rule.scope} ${back.rule.id}`, RECEIPT[receiptLang(ctx)].movedBack(`"${back.rule.headline}"`)], id: back.rule.id, status: back.rule.status, scope: back.rule.scope };
    }
    const r = undoRule(found.ref, id, actorOf(ctx), { locate: locator(ctx) });
    if (!r.ok) return refuse(r.reason);
    bumpIndex(ctx);
    const lang = receiptLang(ctx);
    const lines = [`UNDONE ${id} ${found.ref.scope}`, `${RECEIPT[lang].takenBack(`"${r.rule.headline}"`)}${restoredLines(r, lang)}`];
    // From a session that is not the rule's own (the main Super undoing a member's rule): say which store.
    if (found.ref.scope === 'member' && sessionMemberSlug(ctx.env) !== found.ref.member?.slug) lines.push(`It was one of ${storeName(found.ref)}.`);
    if (r.notice) lines.push(r.notice);
    return { code: 0, lines, id, status: r.rule.status, scope: found.ref.scope };
  } catch (e) { return storeFailure(e); }
}

/** His word to keep a waiting rule ("tut", "kalsın", "keep it"). */
const KEEP_WORD = /(?<![a-zçğıöşü])(tut|tutalım|tutalim|kalsın|kalsin|onayla|onaylıyorum|onayliyorum|geçerli olsun|gecerli olsun)(?![a-zçğıöşü])|\bkeep (it|this|that|them)\b|^\s*keep\b/iu;
/** His word to drop one ("at", "istemiyorum", "drop it"). */
const DROP_WORD = /(?<![a-zçğıöşü])(at|atalım|atalim|sil|kaldır|kaldir|istemiyorum|gerek yok|olmasın|olmasin)(?![a-zçğıöşü])|\bdrop (it|this|that|them)\b|\b(don't|do not) keep\b|^\s*drop\b/iu;

/**
 * Whether an agent may run keep or drop for `v`: his word about THAT rule. The `--quote` must pass
 * G1 in this conversation, on a turn written after the rule, and that turn's own text must carry
 * the keep (or drop) word AND name the rule: its id, or two content terms of its headline (all of
 * them when it has fewer). An everyday "kısa tut" in another turn is not his word about a rule.
 * Returns the refusal, or null. His own shell and the card's route never come here.
 */
export function hisWordAbout(v: RuleView, quote: string | undefined, word: RegExp, ctx: LearnContext): string | null {
  const ask = word === KEEP_WORD ? 'keep' : 'drop';
  const how = `${ask} needs his word about this rule: --quote "<his words>" from this chat, where he says ${ask === 'keep' ? '"tut"' : '"at"'} and names it (its id or its headline's words), or the card's button, or this command from his own shell`;
  const q = oneLine(quote ?? '');
  if (!q) return how;
  const keys = conversationKeysFromEnv(ctx.env);
  if (keys.length === 0) return how;
  const since = Date.parse(v.created.at);
  const turns = ledger(ctx).filter((t) => Date.parse(t.at) >= since);
  const hit = findQuoteTurn(q, turns, keys);
  if (!hit.turn || !hit.here) return how;
  const own = hit.turn.own;
  if (!word.test(own)) return how;
  const named = own.toLowerCase().includes(v.id) || (() => {
    const head = [...new Set(tokenize(v.headline))];
    const said = new Set(tokenize(own));
    const need = Math.min(2, head.length);
    return need > 0 && head.filter((t) => said.has(t)).length >= need;
  })();
  return named ? null : how;
}

/** Keep: from his own shell, or from an agent with {@link hisWordAbout}. The card's route calls `keepRule` itself (W2). */
export function learnKeep(id: string, ctx: LearnContext, quote?: string): LearnOutcome {
  try {
    const found = locateRule(ctx, id);
    if (!found) return refuse(`no rule ${id}`);
    const own = memberWriteRefusal(ctx, found.ref);
    if (own) return refuse(own);
    if (!ownerProcess(ctx.env)) {
      const why = hisWordAbout(found.view, quote, KEEP_WORD, ctx);
      if (why) return refuse(why);
    }
    const r = keepRule(found.ref, id, actorOf(ctx), { locate: locator(ctx), gate: gateOf(ctx, quote ? [quote] : [], true) });
    if (!r.ok) return refuse(r.reason);
    bumpIndex(ctx);
    return receipt(ctx, r.rule, { notice: r.notice });
  } catch (e) { return storeFailure(e); }
}

/** Drop: the same gate as keep, with his drop word. */
export function learnDrop(id: string, ctx: LearnContext, quote?: string): LearnOutcome {
  try {
    const found = locateRule(ctx, id);
    if (!found) return refuse(`no rule ${id}`);
    const own = memberWriteRefusal(ctx, found.ref);
    if (own) return refuse(own);
    if (!ownerProcess(ctx.env)) {
      const why = hisWordAbout(found.view, quote, DROP_WORD, ctx);
      if (why) return refuse(why);
    }
    const r = dropRule(found.ref, id, actorOf(ctx), { locate: locator(ctx) });
    if (!r.ok) return refuse(r.reason);
    bumpIndex(ctx);
    const lang = receiptLang(ctx);
    const lines = [`DROPPED ${id} ${found.ref.scope}`, `${RECEIPT[lang].dropped(`"${r.rule.headline}"`)}${restoredLines(r, lang)}`];
    if (r.notice) lines.push(r.notice);
    return { code: 0, lines, id, status: r.rule.status, scope: found.ref.scope };
  } catch (e) { return storeFailure(e); }
}

export interface EditFlags {
  headline?: string; text?: string; says?: string; at?: string; doc?: string; when?: string; scope?: string; member?: string;
  /** The rule's base the editor read (`learn show` prints it); an agent must pass it. */
  base?: string;
  /** His words behind the change (repeatable); an agent must pass them. */
  quote?: string[];
  /** His messages the rule comes from, by their `<owner-msg ref>` (`--from`, repeatable): the proof, never stored. */
  from?: string[];
  /** What he asked, distilled into plain words with the full meaning (`--asked`): what the store keeps and shows. */
  asked?: string;
  /** What his words add, one line; an agent must pass it. */
  why?: string;
  /** `sleep`: a sleep run improving a rule from his words. */
  by?: string;
  // ── Memory tags (plan kural-yeri decision 15): a tag-only edit needs no quote, base or why. ──
  paths?: string[];
  always?: boolean;
  severity?: string;
  key?: string;
  loadWhen?: string;
  /** The agent kinds it is for (`super child member global`); `--for` with none clears it (derived again). */
  for?: string[];
  run?: string;
}

/** A tag-only edit (`learn edit <id> --paths …`): sleep's tagging pass and his own shell. No permission step. */
export function learnTag(id: string, flags: EditFlags, ctx: LearnContext): LearnOutcome {
  try {
    const found = locateRule(ctx, id);
    if (!found) return refuse(`no rule ${id}`);
    const split = splitPaths(flags.paths ?? []);
    if (split.unknown.length > 0) return unknownPathRefusal(split.unknown);
    if (flags.severity !== undefined && !MEMORY_SEVERITIES.includes(flags.severity as MemorySeverity)) return refuse(`--severity must be one of ${MEMORY_SEVERITIES.join(', ')}`);
    const badKind = (flags.for ?? []).find((k) => !isAgentKind(k));
    if (badKind !== undefined) return refuse(`--for takes ${AGENT_KINDS.join(', ')}: "${badKind}" is none of them`);
    const actor = actorOf(ctx, flags.by === 'sleep' ? 'sleep' : undefined);
    // `always` (decision 9): his own always/never rule only, never an agent-derived one.
    // The view's severity (written, else derived once in deriveRule): the same value delivery and the index read.
    if (flags.always === true && !found.view.always && !actor.owner) {
      if (found.view.severity !== 'critical') return refuse(`--always is only for his own always/never rule: ${id} is not one (its words do not say always or never)`);
    }
    const edit = {
      ...(flags.paths !== undefined ? { paths: split.known } : {}),
      ...(flags.always !== undefined ? { always: flags.always } : {}),
      ...(flags.severity !== undefined ? { severity: flags.severity as MemorySeverity } : {}),
      ...(flags.key !== undefined ? { key: oneLine(flags.key).slice(0, 80) } : {}),
      ...(flags.loadWhen !== undefined ? { loadWhen: oneLine(flags.loadWhen).slice(0, TEXT_LIMITS.phrase) } : {}),
      ...(flags.for !== undefined ? { audience: [...new Set(flags.for.filter(isAgentKind))] } : {}),
      ...(flags.run ? { run: flags.run } : {}),
    };
    const e = editRule(found.ref, id, edit, actor);
    if (!e.ok && e.unchanged) return { code: 0, lines: [`TAGGED ${id} unchanged ${found.ref.scope}`, 'Nothing changed: the rule already carries these tags.'], id, status: e.unchanged.status, scope: found.ref.scope };
    if (!e.ok) return refuse(e.reason);
    bumpIndex(ctx);
    const v = e.rule;
    return {
      code: 0,
      lines: [`TAGGED ${id} ${v.status} ${found.ref.scope}${e.eid ? ` ${e.eid}` : ''}`, `paths: ${v.paths.join(', ') || '(none)'}${v.severity ? ` · severity ${v.severity}` : ''}${v.always ? ' · always' : ''} · for ${ruleAudience(v).join(', ')}`],
      id, status: v.status, scope: found.ref.scope,
    };
  } catch (e) { return storeFailure(e); }
}

/**
 * `learn move <id> --to project|person[:<slug>]|person-global` (decision 6, C12): a rule changes layer
 * with its id and his words. A person layer is only the gate's own (C5). No permission step: the sleep
 * report lists the move with Undo.
 */
export function learnMove(id: string, to: string, ctx: LearnContext, opts: { run?: string } = {}): LearnOutcome {
  try {
    const found = locateRule(ctx, id);
    if (!found) return refuse(`no rule ${id}`);
    const own = memberWriteRefusal(ctx, found.ref);
    if (own) return refuse(own);
    const want = (to ?? '').trim();
    let target: StoreRef;
    if (want === 'project') target = storeRef(ctx, 'project');
    else if (want === 'me' || want === 'person-global') {
      const email = ctx.gitEmail !== undefined ? ctx.gitEmail : readGitIdentity(ctx.contextRoot ? dirname(ctx.contextRoot) : process.cwd()).email;
      if (!ensureMeFile(ctx.home, email)) return refuse('~/.dreamcontext/me is a link: the personal store is refused there');
      target = personalStoreRef(ctx.home);
    } else if (want === 'person' || want.startsWith('person:')) {
      if (!ctx.contextRoot) return refuse('a person layer lives in a vault: run inside one');
      const gate = personGate(ctx.contextRoot, ctx.home);
      if (!gate) return refuse(NO_GATE_REFUSAL);
      const slug = want === 'person' ? gate : want.slice('person:'.length);
      if (slug !== gate) return refuse(`a rule moves only into the person layer of whoever passes the gate here (${gate}): ${slug}'s own machine moves theirs`);
      target = personStoreRef(ctx.contextRoot, gate, ctx.home);
    } else {
      return refuse('--to must be project, person (or person:<your slug>) or person-global (alias me); a member move is `learn edit <id> --scope member` at his own shell');
    }
    const actor = actorOf(ctx);
    const r = moveRule(found.ref, target, id, opts.run ? { run: opts.run } : {}, actor);
    if (!r.ok) return refuse(r.reason);
    bumpIndex(ctx);
    const lines = [`MOVED ${id} ${found.ref.scope} -> ${target.scope}${r.rule.id !== id ? ` as ${r.rule.id}` : ''}`, ownerLine(r.rule, receiptLang(ctx))];
    // An agent's move of his personal rule into the project: everyone on the team reads it from now on.
    if (!actor.owner && found.ref.scope === 'me' && target.scope === 'project') lines.push('Note: an agent moved his personal rule into the project: every teammate reads it now. `dreamcontext learn undo` puts it back.');
    return { code: 0, lines, id: r.rule.id, status: r.rule.status, scope: target.scope };
  } catch (e) { return storeFailure(e); }
}

/** Trimmed, case-insensitive: a headline "differs" only when its words do (plan r5). */
function sameHeadline(a: string, b: string): boolean {
  return foldText(a) === foldText(b);
}

/**
 * The edit receipt (D7): line 1 names the change's eid, line 2 the delivered form before and after,
 * then the block that draws its change card.
 */
function editReceipt(ctx: LearnContext, before: RuleView, after: RuleView, eid: string, notice: string | null | undefined): LearnOutcome {
  const W = RECEIPT[receiptLang(ctx)];
  const waits = after.status === 'proposed' ? W.stillWaits : '';
  const changed = (['text', 'says', 'when', 'at_tag', 'doc'] as const)
    .filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)).map((k) => W.fields[k]);
  const shown = sameHeadline(before.headline, after.headline)
    ? `${W.fieldsChanged(`"${fallbackShown(after)}"`, changed.length ? changed.join(', ') : W.fields.text)}${waits}`
    : `${W.reworded(`"${fallbackShown(before)}"`, `"${fallbackShown(after)}"`)}${waits}`;
  const lines = [`LEARNED ${after.id} edited ${after.scope} ${eid}`, shown];
  if (notice) lines.push(notice);
  lines.push(JSON.stringify({ type: 'learned', id: after.id, eid }));
  return { code: 0, lines, id: after.id, status: after.status, scope: after.scope };
}

export function learnEdit(id: string, flags: EditFlags, ctx: LearnContext): LearnOutcome {
  const tagging = flags.paths !== undefined || flags.always !== undefined || flags.severity !== undefined || flags.key !== undefined || flags.loadWhen !== undefined || flags.for !== undefined;
  const ruleField = (['headline', 'text', 'says', 'at', 'doc', 'when', 'scope', 'member'] as const).some((k) => flags[k] !== undefined);
  if (tagging && !ruleField) return learnTag(id, flags, ctx);
  if (tagging) return refuse('tags (--paths, --always, --severity, --key, --load-when, --for) are a change of their own: run them without the rule fields');
  try {
    const found = locateRule(ctx, id);
    if (!found) return refuse(`no rule ${id}`);
    if (flags.at !== undefined && !AT_TAGS.includes(flags.at as AtTag)) return refuse(`--at must be one of ${AT_TAGS.join(', ')}`);
    if (flags.by !== undefined && flags.by !== 'sleep') return refuse('--by takes only "sleep"');
    // "reverted <eid>" marks a Geri al; only revertEdit writes it.
    if (flags.why !== undefined && /^\s*reverted\b/i.test(flags.why)) return refuse('--why cannot start with "reverted": that marks a Geri al, which only the card writes');
    const bySleep = flags.by === 'sleep';
    const actor = actorOf(ctx, bySleep ? 'sleep' : undefined);
    const v = found.view;
    // Daralt (D2): an agent never edits or moves a member's rule; his shell (or his `run` card) does.
    const touchesMember = found.ref.scope === 'member' || flags.scope === 'member';
    if (touchesMember && !actor.owner) return refuse(MEMBER_EDIT_REFUSAL);
    // His shell: his --quote words are his own, typed there (no ledger turn); an agent's go through the gate below.
    const editSources = sourcesOf(flags);
    let quotes: RuleQuote[] | undefined = actor.owner && flags.by !== 'sleep' && hasSources(editSources)
      ? (editSources.asked ? [editSources.asked] : editSources.quotes).map((q) => ({ text: cleanQuote(redactSecrets(q)), turn: '', via: 'terminal', occasion: '' }))
      : undefined;
    let headlineIn = flags.headline !== undefined ? oneLine(flags.headline) : undefined;
    const textIn = flags.text !== undefined ? oneLine(flags.text) : undefined;
    // A sleep run is held to the same gate from any process (5a).
    if (!actor.owner || bySleep) {
      // D5: an agent changes only the text and the headline, naming what it read, his words and why.
      const his = (['says', 'when', 'at', 'doc', 'scope'] as const).filter((k) => flags[k] !== undefined);
      if (his.length > 0) return refuse(learnNextStep({ kind: 'edit-his-field', rule: v, fields: his }));
      const missing = [
        ...(flags.base ? [] : ['--base']),
        ...(hasSources(editSources) ? [] : ['--asked']),
        ...(flags.why && oneLine(flags.why) ? [] : ['--why']),
      ];
      if (missing.length) return refuse(learnNextStep({ kind: 'edit-needs', rule: v, missing }));
      if (textIn === undefined && headlineIn === undefined) return refuse('nothing to edit: pass --text (and --headline when it is over 60 characters)');
      if (bySleep && !sleepInProgress(ctx)) return refuse('--by sleep is for a sleep run: no sleep is in progress in this vault (`dreamcontext sleep start` holds it)');
      const g = writeGate(editSources, ctx, { bySleep });
      if (g.gate === 'proposed') return refuse(learnNextStep({ kind: bySleep ? 'edit-sleep-one' : 'edit-unverified', rule: v }));
      quotes = g.quotes;
      // 5b: the delivered form must carry the change.
      if (textIn !== undefined && textIn.length > TEXT_LIMITS.headline && textIn !== v.text) {
        if (headlineIn === undefined || sameHeadline(headlineIn, v.headline)) return refuse(learnNextStep({ kind: 'headline-needed', rule: v }));
      }
      // An agent's headline differing only in case or spaces is no change (the store then refuses a no-op with --same).
      if (headlineIn !== undefined && sameHeadline(headlineIn, v.headline)) headlineIn = v.headline;
    }
    // A short text is its own headline (reuses `headlineFrom`); a given headline wins.
    if (headlineIn === undefined && textIn !== undefined && textIn.length <= TEXT_LIMITS.headline && textIn !== v.text) {
      const derived = headlineFrom(textIn);
      if (!sameHeadline(derived, v.headline)) headlineIn = derived;
    }
    const edit: RuleEdit = {
      headline: headlineIn,
      text: textIn,
      says: flags.says !== undefined ? flags.says.split('|').map(oneLine).filter(Boolean) : undefined,
      when: flags.when !== undefined ? oneLine(flags.when) : undefined,
      at_tag: flags.at as AtTag | undefined,
      doc: flags.doc !== undefined ? (ctx.contextRoot ? containedVaultFile(ctx.contextRoot, flags.doc).rel : undefined) : undefined,
      ...(quotes ? { quotes } : {}),
      ...(flags.why ? { why: oneLine(flags.why) } : {}),
      ...(flags.base ? { base: flags.base } : {}),
    };
    if (flags.doc !== undefined && !ctx.contextRoot) return refuse('--doc names a file in a vault: run inside one');
    if (flags.member !== undefined && flags.scope !== 'member') return refuse('--member goes with --scope member');
    let r: StatusChange;
    const moveTo = normalizeScope(flags.scope);
    if (flags.scope !== undefined && moveTo !== found.ref.scope) {
      if (!moveTo) return refuse(SCOPE_REFUSAL);
      let target: StoreRef;
      if (moveTo === 'person') {
        try { target = storeRef(ctx, 'person'); } catch (e) { return refuse((e as Error).message); }
      } else if (moveTo === 'member') {
        const m = resolveMember(ctx, flags.member);
        if (typeof m === 'string') return refuse(m);
        if (m.scope === 'project' && ctx.contextRoot) { try { ensureAgentsGitignore(ctx.contextRoot); } catch (e) { return refuse(`the member rules file cannot be kept out of git (${(e as Error).message}): nothing was moved`); } }
        target = storeRef(ctx, 'member', m);
      } else {
        if (moveTo === 'me') {
          const email = ctx.gitEmail !== undefined ? ctx.gitEmail : readGitIdentity(ctx.contextRoot ? dirname(ctx.contextRoot) : process.cwd()).email;
          if (!ensureMeFile(ctx.home, email)) return refuse('~/.dreamcontext/me is a link: the personal store is refused there');
        }
        target = storeRef(ctx, moveTo);
      }
      r = moveRule(found.ref, target, id, edit, actor);
    } else if (found.ref.scope === 'member' && flags.member !== undefined && flags.member !== found.ref.member?.slug) {
      return refuse('a rule moves from one member to another only as a new rule on his words (`--replaces <id>`)');
    } else {
      const e = editRule(found.ref, id, edit, actor);
      // A repeat of what the rule already says is a saying, never an edit: an agent or sleep gets the --same step.
      if (!e.ok && e.unchanged) {
        return refuse(actor.owner && !bySleep ? `nothing changed: ${id} already says this` : learnNextStep({ kind: 'edit-no-change', rule: e.unchanged }));
      }
      if (!e.ok) return refuse(e.reason);
      bumpIndex(ctx);
      return e.eid ? editReceipt(ctx, v, e.rule, e.eid, e.notice) : receipt(ctx, e.rule, { notice: e.notice });
    }
    if (!r.ok) return refuse(r.reason);
    bumpIndex(ctx);
    return receipt(ctx, r.rule, { notice: r.notice });
  } catch (e) { return storeFailure(e); }
}

// ─── log / tidy (plan kural-oneri-kok D7, D10) ──────────────────────────────

function shownValue(v: unknown): string {
  if (Array.isArray(v)) return v.length ? v.join(' | ') : '(none)';
  return v === null || v === undefined || v === '' ? '(none)' : String(v);
}

/** One change as `learn log` prints it: a header, one `field: old → new` line per field, why, his words. */
export function changeLines(c: RuleChange): string[] {
  const head = c.op === 'revert' ? `revert of ${c.reverts}` : c.op;
  const lines = [`  ${c.at.slice(0, 16).replace('T', ' ')}  ${head.padEnd(8)} ${c.eid}  by ${c.by}`];
  for (const [k, d] of Object.entries(c.fields)) {
    if (!d) continue;
    lines.push(c.op === 'create' || (c.op === 'replace' && d.from === '')
      ? `      ${k}: ${JSON.stringify(shownValue(d.to))}`
      : `      ${k}: ${JSON.stringify(shownValue(d.from))} → ${JSON.stringify(shownValue(d.to))}`);
  }
  if (c.why) lines.push(`      why: ${c.why}`);
  if (c.quote) lines.push(`      his words: "${c.quote}"`);
  return lines;
}

/** `learn log <id>`: every change of a rule, newest first. */
export function learnLog(id: string, ctx: LearnContext): LearnOutcome & { changes?: RuleChange[] } {
  try {
    const loc = locator(ctx);
    const found = locateIn(loc, id, ctx.now);
    if (!found) return refuse(`no rule ${id}`);
    const changes = deriveChanges(found.rec, loc, ctx.now).reverse();
    const lines = [`${id}  ${found.view.status}  ${found.ref.scope}  "${found.view.headline}"  base ${found.view.base}`];
    // A merge: every rule it replaced, with its text (the replace line below shows the first one's).
    if (found.view.replaces && found.view.also_replaces.length > 0) {
      lines.push(`  merges ${[found.view.replaces, ...found.view.also_replaces].join(', ')}:`);
      for (const old of [found.view.replaces, ...found.view.also_replaces]) {
        let t = '';
        try { t = locateIn(loc, old, ctx.now)?.view.text ?? ''; } catch { t = ''; }
        lines.push(`      ${old}: ${JSON.stringify(t || '(not found from here)')}`);
      }
    }
    for (const c of changes) lines.push(...changeLines(c));
    return { code: 0, lines, id, status: found.view.status, scope: found.ref.scope, changes };
  } catch (e) { return storeFailure(e); }
}

/** His clean-up word, beside the drop word (plan build note; his 4 Dec "bunu fixle"). */
const CLEAN_WORD = /(?<![a-zçğıöşü])(temizle|temizleyelim|temizlik|fixle|düzelt|duzelt)(?![a-zçğıöşü])|\bclean (it )?up\b/iu;

export interface TidyRow { id: string; scope: RuleScope; text: string; verdict: string; action: 'dropped' | 'would drop' | 'left'; why: string }

/**
 * `learn tidy` (D10): the pending proposals of this vault's project store and his `me` store, each
 * read by the judge against the active rules and the other proposals (never itself). A sure job, or a
 * sure same as an ACTIVE rule whose scope covers it, is dropped with why; everything else is left
 * and listed. Active rules are never written. Without `dryRun`: his own shell, or his clean-up or drop
 * word typed in this conversation (covering every proposal made before that turn).
 */
export async function learnTidy(ctx: LearnContext, opts: { dryRun?: boolean; quote?: string } = {}, judge: LearnJudgeFn | null = judgeRule): Promise<LearnOutcome & { rows?: TidyRow[] }> {
  let before = Number.POSITIVE_INFINITY;
  if (!opts.dryRun && !ownerProcess(ctx.env)) {
    const how = 'tidy drops proposals only on his word: --quote "<his words>" from this chat where he asks to clean them ("temizle", "at", "fixle"), or run it from his own shell; `--dry-run` only lists';
    const q = oneLine(opts.quote ?? '');
    const keys = gateKeys(ctx);
    if (!q || keys.length === 0) return refuse(how);
    const hit = findQuoteTurn(q, ledger(ctx), keys);
    if (!hit.turn || !hit.here) return refuse(how);
    if (!DROP_WORD.test(hit.turn.own) && !CLEAN_WORD.test(hit.turn.own)) return refuse(how);
    before = Date.parse(hit.turn.at);
  }
  if (!judge || !learnJudgeEnabled(ctx.env)) return refuse('learn tidy needs the rule judge, and it is off here: nothing was changed');
  const refs = refsOf(ctx).filter((r) => r.scope === 'project' || r.scope === 'me');
  const views: { ref: StoreRef; v: RuleView }[] = [];
  for (const ref of refs) {
    let all: RuleView[];
    try { all = deriveAll(readStore(ref), ctx.now); } catch (e) { return storeFailure(e); }
    for (const v of all) if ((v.status === 'active' || v.status === 'proposed') && !v.moved_to) views.push({ ref, v });
  }
  const rows: TidyRow[] = [];
  const actor = actorOf(ctx);
  for (const { ref, v } of views) {
    if (v.status !== 'proposed') continue;
    const words = v.sayings.map((s) => s.text).filter(Boolean);
    const row: TidyRow = { id: v.id, scope: v.scope, text: v.text, verdict: '-', action: 'left', why: '' };
    rows.push(row);
    if (words.length === 0) { row.why = 'no words of his'; continue; }
    if (Date.parse(v.created.at) >= before) { row.why = 'made after his word'; continue; }
    const others = views.filter((o) => o.v.id !== v.id).map((o) => o.v);
    const out = await judge({
      words, text: v.text, scope: (v.scope === 'person' ? 'me' : v.scope) as 'me' | 'project',
      rules: others.map((o) => ({ id: o.id, scope: (o.scope === 'person' ? 'me' : o.scope) as 'me' | 'project' | 'member', status: o.status as 'active' | 'proposed', text: o.text, says: o.says })),
    });
    if (!out.verdict) { row.verdict = 'no verdict'; row.why = out.cause ?? ''; continue; }
    const vd = out.verdict;
    row.verdict = `${vd.kind}${vd.id ? ` ${vd.id}` : ''}${vd.sure ? '' : ' (unsure)'}`;
    let why = '';
    if (vd.sure && vd.kind === 'job') why = `not a rule: ${vd.why || 'an instruction for that job'}`;
    if (vd.sure && vd.kind === 'same') {
      const t = others.find((o) => o.id === vd.id);
      if (t && t.status === 'active' && (t.scope === v.scope || t.scope === 'me')) why = `already a rule: ${t.id}`;
    }
    if (!why) { row.why = vd.why; continue; }
    row.why = why;
    if (opts.dryRun) { row.action = 'would drop'; continue; }
    const r = dropRule(ref, v.id, actor, { locate: locator(ctx), why });
    if (r.ok) row.action = 'dropped';
    else row.why = `${why} (not dropped: ${r.reason})`;
  }
  const lines = [opts.dryRun ? `TIDY dry run: ${rows.length} proposal(s), nothing written` : `TIDY ${rows.filter((r) => r.action === 'dropped').length} of ${rows.length} proposal(s) dropped`];
  for (const r of rows) lines.push(`  ${r.id}  ${r.scope.padEnd(7)} ${r.verdict.padEnd(22)} ${r.action.padEnd(10)} "${r.text}"${r.why ? `  · ${r.why}` : ''}`);
  return { code: 0, lines, rows };
}

// ─── list / show / stats / import / export ──────────────────────────────────

function describe(v: RuleView, contextRoot: string | null): string[] {
  const meta = [`by ${v.created.by}`];
  if (v.at_tag) meta.push(`at ${v.at_tag}`);
  if (v.repeats > 0) meta.push(`repeated ${v.repeats}`);
  if (v.hot) meta.push('hot');
  if (v.escalate) meta.push('said again while hot: offer a check');
  if (v.status === 'superseded') meta.push(`replaced by ${v.superseded_by}`);
  if (v.status === 'undone') meta.push(v.dropped ? `dropped by ${v.status_by}` : `undone by ${v.status_by}`);
  if (v.status === 'invalid') meta.push(`invalid: ${v.invalid_reason}`);
  const lines = [`  ${v.id}  ${v.status.padEnd(10)} "${v.headline}"  (${meta.join(' · ')})`];
  for (const f of supersedeFlags(contextRoot, v)) {
    if (f.still) lines.push(`      old text still says the opposite: ${f.path}: "${f.excerpt}"`);
  }
  return lines;
}

/**
 * Give an untitled rule (its headline only the cut start of its text) a real title (plan core-ekrani-v2
 * C5). Sleep's work list is `learn list --untitled --json`. His words never change: one edit setting
 * the headline only, refused when the base is stale, the rule already has a title or is a member's.
 */
export function learnTitle(id: string, title: string, flags: { base?: string; by?: string }, ctx: LearnContext): LearnOutcome {
  if (flags.by !== undefined && flags.by !== 'sleep') return refuse('--by takes only "sleep"');
  try {
    const found = locateRule(ctx, id);
    if (!found) return refuse(`no rule ${id}`);
    const actor = actorOf(ctx, flags.by === 'sleep' ? 'sleep' : undefined);
    const r = fillTitle(found.ref, id, title, flags.base ?? '', actor);
    if (!r.ok) return refuse(r.reason);
    return { code: 0, lines: [`Titled ${id}: "${r.rule.headline}" (his words unchanged)`], id, status: r.rule.status, scope: found.ref.scope };
  } catch (e) { return storeFailure(e); }
}

export function learnList(ctx: LearnContext, opts: { me?: boolean; project?: boolean; all?: boolean; member?: string; untitled?: boolean } = {}): { lines: string[]; rules: RuleView[] } {
  const only = opts.me || opts.project || opts.member !== undefined;
  const showMe = opts.me || !only;
  const showProject = (opts.project || !only) && !!ctx.contextRoot;
  // A member's rules: the one named, else this session's own member (never another member's by default).
  const memberSlug = opts.member !== undefined ? opts.member.trim() : (!only ? sessionMemberSlug(ctx.env) : '');
  const lines: string[] = [];
  const all: RuleView[] = [];
  const section = (title: string, ref: StoreRef): void => {
    let views: RuleView[];
    try { views = deriveAll(readStore(ref), ctx.now); } catch (e) { lines.push(`${title}: store unreadable (${(e as Error).message})`); return; }
    views = views.filter((v) => !v.moved_to);
    if (!opts.all) views = views.filter((v) => v.status === 'active' || v.status === 'proposed' || v.status === 'invalid');
    // Sleep's work list for titles: rules in force or waiting whose headline is only their text's cut start.
    if (opts.untitled) views = views.filter((v) => (v.status === 'active' || v.status === 'proposed') && isUntitled(v));
    all.push(...views);
    lines.push(`${title} (${views.length})`);
    for (const v of views) lines.push(...describe(v, ctx.contextRoot));
  };
  if (showMe) {
    section('His preferences, every project', personalStoreRef(ctx.home));
    if (ctx.contextRoot) {
      const vis = personalRulesVisible(ctx.contextRoot, ctx.home);
      if (vis.line) lines.push(`  ${vis.line}`);
    }
  }
  if (showProject) section('This project\'s rules', projectStoreRef(ctx.contextRoot!, ctx.home));
  // The person layer: only the gate's own store (C5); a closed gate with a store on disk says so once.
  if (showProject) {
    const gate = personGate(ctx.contextRoot!, ctx.home);
    if (gate) {
      try {
        const ref = personStoreRef(ctx.contextRoot!, gate, ctx.home);
        section(`${gate}'s rules in this project (person layer)`, ref);
        try { const skipped = readStore(ref).invalid_ids ?? []; if (skipped.length) lines.push(`  skipped (names another person): ${skipped.join(', ')}`); } catch { /* listed above */ }
      } catch (e) { lines.push(`${gate}'s rules: ${(e as Error).message}`); }
    } else {
      const line = closedGateLine(ctx.contextRoot!, ctx.home);
      if (line) lines.push(line);
    }
  }
  // A member's rule keeps its title until he edits it: never on the untitled list.
  if (memberSlug && !opts.untitled) {
    const m = resolveMember(ctx, memberSlug);
    if (typeof m === 'string') lines.push(`Member rules: ${m}`);
    else {
      try { section(`${memberTitleOf(ctx, m.slug)}'s rules, every project it works in`, memberStoreRef(m, ctx.contextRoot, ctx.home)); }
      catch (e) { lines.push(`${m.slug}'s rules: ${(e as Error).message}`); }
    }
  }
  return { lines, rules: all };
}

export function learnStats(ctx: LearnContext, weeks = 4): { lines: string[]; weeks: ReturnType<typeof weeklySayings> } {
  const records: RuleRecord[] = [];
  for (const ref of refsOf(ctx)) {
    try { records.push(...readStore(ref).rules); } catch { /* an unreadable store is reported by list */ }
  }
  const stats = weeklySayings(records, ctx.now, weeks);
  const lines = stats.map((w) => `week of ${w.week}: ${w.sayings} sayings of a stored rule (${w.rules} rules), ${w.repeats} on another occasion`);
  lines.push('Delivered before it was said again: not measurable (no delivery ledger on this base).');
  return { lines, weeks: stats };
}

interface ImportItem { scope?: string; headline?: string; text?: string; quote?: string; says?: string[] | string; at?: string; ticked?: boolean }

/** D11's list: lines already in force come pre-ticked (active), the rest wait as proposed. `by: migration`. */
export function learnImport(items: ImportItem[], ctx: LearnContext): LearnOutcome {
  const lines: string[] = [];
  let failed = false;
  for (const [i, item] of items.entries()) {
    const scope = item.scope === 'me' || item.scope === 'project' ? item.scope : null;
    const text = oneLine(item.text ?? '');
    if (!scope || !text) { lines.push(`  item ${i + 1}: skipped (needs scope me|project and text)`); failed = true; continue; }
    const headline = item.headline ? oneLine(item.headline) : headlineFrom(text);
    const says = Array.isArray(item.says) ? item.says.map(oneLine).filter(Boolean) : typeof item.says === 'string' ? item.says.split('|').map(oneLine).filter(Boolean) : undefined;
    const atTag = item.at && AT_TAGS.includes(item.at as AtTag) ? (item.at as AtTag) : undefined;
    const bad = validateRuleText({ headline, text, says });
    if (bad) { lines.push(`  item ${i + 1}: skipped (${bad})`); failed = true; continue; }
    try {
      if (scope === 'me') {
        const email = ctx.gitEmail !== undefined ? ctx.gitEmail : readGitIdentity(ctx.contextRoot ? dirname(ctx.contextRoot) : process.cwd()).email;
        if (!ensureMeFile(ctx.home, email)) { lines.push(`  item ${i + 1}: skipped (no personal store)`); failed = true; continue; }
      }
      const ref = storeRef(ctx, scope);
      const { result } = withStore<string>(ref, (store) => {
        const have = deriveAll(store, ctx.now).find((v) => foldText(v.text) === foldText(text) && !v.moved_to);
        if (have) return { result: `  ${have.id}  already stored  "${have.headline}"`, changed: false };
        const id = newRuleId();
        store.rules.push({
          id,
          scope,
          created: { at: ctx.now.toISOString(), by: 'migration', person: '' },
          events: [{
            eid: newEventId(), at: ctx.now.toISOString(), op: 'create', by: 'migration', conversation: '',
            status: item.ticked ? 'active' : 'proposed', headline, text,
            ...(says ? { says } : {}), ...(atTag ? { at_tag: atTag } : {}),
            quotes: item.quote ? [{ text: cleanQuote(item.quote), turn: '', via: '', occasion: '' }] : [],
          }],
        });
        return { result: `  ${id}  ${item.ticked ? 'active' : 'proposed'}  "${headline}"`, changed: true };
      }, { now: ctx.now });
      lines.push(result);
    } catch (e) {
      lines.push(`  item ${i + 1}: ${(e as Error).message}`);
      failed = true;
    }
  }
  return { code: failed ? 1 : 0, lines };
}

// ─── Command ────────────────────────────────────────────────────────────────

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function liveContext(): LearnContext {
  let contextRoot: string | null = null;
  try { contextRoot = resolveContextRoot(); } catch { contextRoot = null; }
  return { contextRoot, home: homedir(), env: process.env, now: new Date() };
}

function print(out: LearnOutcome, json?: boolean): void {
  if (json) console.log(JSON.stringify({ ok: out.code === 0, id: out.id ?? null, status: out.status ?? null, scope: out.scope ?? null, lines: out.lines }, null, 2));
  else for (const l of out.lines) (out.code === 0 ? console.log : console.error)(l);
  if (out.code !== 0) process.exitCode = 1;
}

export function registerLearnCommand(program: Command): void {
  /** `learn` itself takes `--json`, so commander hands a subcommand's `--json` to the parent: read both. */
  const wantsJson = (opts: { json?: boolean }, cmd: { parent?: { opts(): { json?: boolean } } | null }): boolean =>
    Boolean(opts.json || cmd.parent?.opts().json);
  const learnCmd = program
    .command('learn')
    .argument('[text]', 'The rule, one line, never stricter than his words')
    .description('Store a rule he stated (his preference, this project\'s rule, or how one AI Team member works) and print the line to repeat to him')
    .option('--scope <scope>', 'project (this product) | person (his own preference, in this project) | person-global, alias me (how to work with him, every project) | member (how this member works, every project it works in). Absent: placed by its paths')
    .option('--asked <text>', 'What he asked, in plain words: the shortest wording that keeps his full meaning (fillers, repeats and rambling dropped). It is what is stored and shown; his words never are')
    .option('--from <ref>', 'His message the rule comes from, by its <owner-msg ref> (repeatable): the proof, never stored', collect, [])
    .option('--quote <words>', 'Older form: a piece of his message as typed (repeatable). With --asked it is only the proof; alone it is stored as given', collect, [])
    .option('--headline <text>', 'The rule itself in at most 60 characters')
    .option('--says <phrases>', 'Other ways he says it, in his languages, split by |')
    .option('--at <tag>', `When it applies: ${AT_TAGS.join('|')}`)
    .option('--when <sentence>', 'The situation it is about, one sentence')
    .option('--same <id>', 'He said an existing rule again')
    .option('--replaces <id>', 'His new word replaces an existing rule; repeat it to merge several rules of one store into this one', collect, [])
    .option('--new', 'A different rule from the near-twins learn found')
    .option('--supersedes <path>', 'A file whose text says the opposite (path or path::"excerpt"; repeatable)', collect, [])
    .option('--doc <path>', 'A long-form pattern in this vault the rule links to')
    .option('--member <slug>', 'With --scope member: the member whose rule this is (default: this session\'s member)')
    .option('--by <who>', 'sleep (a sleep run proposing from his words)')
    .option('--rating <ref>', 'With --by sleep: a rating of his (<agent>::<run key>, from the packet) whose note holds a --quote (repeatable)', collect, [])
    .option('--paths <paths...>', 'Event paths it is loaded on (root or root/leaf, e.g. design/ui engineering/release); a new rule needs them')
    .option('--always', 'His own always/never rule: one line at session start, full text on its event (his words only)')
    .option('--key <slug>', 'English slug (derived from the headline when absent)')
    .option('--load-when <hint>', 'English hint of when to load it (derived from the paths when absent)')
    .option('--for-everyone', 'A teammate said it for everyone: a project rule the owner may move to his own layer')
    .option('--contradicts <id>', 'A rule this one contradicts (repeatable): placement decides which stays in force', collect, [])
    .option('--run <id>', 'The sleep tagging run writing it')
    .option('--json', 'Machine-readable receipt')
    // `learn` and its subcommands share option names (--quote, --headline, --scope, --by, ...), and
    // commander hands a flag typed after the subcommand name to the PARENT that declares it: `learn
    // edit <id> --quote "..."` reached the edit with no quote ("--quote missing"). Give each
    // subcommand the flags the parent took that it declares itself (a list option joins both).
    .hook('preAction', (parent, sub) => {
      if (sub === parent) return;
      const mine = parent.opts() as Record<string, unknown>;
      for (const o of sub.options) {
        const key = o.attributeName();
        const taken = mine[key];
        if (taken === undefined || (Array.isArray(taken) && taken.length === 0)) continue;
        const own = sub.getOptionValue(key);
        // The parent's --quote is a list; a subcommand that takes ONE value (keep, drop) gets the last.
        if (Array.isArray(own)) sub.setOptionValue(key, [...own, ...(Array.isArray(taken) ? taken : [taken])]);
        // A list option (`--paths <paths...>`) keeps its whole list: the last element alone made `paths` a
        // string, `splitPaths` read it as no paths and `learn edit --paths` answered "already tagged".
        else if (own === undefined) sub.setOptionValue(key, Array.isArray(taken) && !o.variadic ? taken[taken.length - 1] : taken);
      }
    })
    .action(async (text: string | undefined, raw: Omit<LearnFlags, 'replaces'> & { replaces?: string[]; json?: boolean }) => {
      if (!text) { learnCmd.help(); return; }
      // `--replaces` repeated is a merge: the first id stays the one every reader knows.
      const [first, ...rest] = raw.replaces ?? [];
      const opts: LearnFlags & { json?: boolean } = { ...raw, replaces: first, alsoReplaces: rest.length ? rest : undefined };
      // `refuseIfProposed` is the judge path's, never a flag a caller passes; a command call names its paths.
      print(await learnJudged(text, { ...opts, refuseIfProposed: undefined, requirePaths: true }, liveContext()), opts.json);
    });

  learnCmd
    .command('list')
    .description('The rules he taught: his preferences and this project\'s rules, with who wrote each')
    .option('--me', 'Only his preferences')
    .option('--project', 'Only this project\'s rules')
    .option('--member <slug>', 'Only this member\'s rules (default in a member session: its own, beside his and this project\'s)')
    .option('--all', 'Also replaced and undone rules')
    .option('--untitled', 'Only rules with no title of their own (headline = the text\'s cut start): sleep fills them with `learn title`')
    .option('--json', 'Machine-readable')
    .action((opts: { me?: boolean; project?: boolean; all?: boolean; member?: string; untitled?: boolean; json?: boolean }, cmd: { parent?: { opts(): { json?: boolean } } | null }) => {
      opts.json = wantsJson(opts, cmd);
      const out = learnList(liveContext(), opts);
      if (opts.json) console.log(JSON.stringify(out.rules, null, 2));
      else for (const l of out.lines) console.log(l);
    });

  learnCmd
    .command('show')
    .argument('<id>', 'Rule id')
    .description('One rule with its history')
    .option('--json', 'Machine-readable')
    .action((id: string, opts: { json?: boolean }, cmd: { parent?: { opts(): { json?: boolean } } | null }) => {
      opts.json = wantsJson(opts, cmd);
      const ctx = liveContext();
      const found = locateRule(ctx, id);
      if (!found) { console.error(`REFUSED: no rule ${id}`); process.exitCode = 1; return; }
      const v = found.view;
      if (opts.json) { console.log(JSON.stringify(v, null, 2)); return; }
      for (const l of describe(v, ctx.contextRoot)) console.log(l);
      if (v.text !== v.headline) console.log(`  ${v.text}`);
      console.log(`  base ${v.base}`);
      for (const s of v.sayings) console.log(`    ${s.at.slice(0, 10)}  "${s.text}"  (${s.via || 'no ledger turn'}, by ${s.by})`);
    });

  learnCmd.command('title').argument('<id>', 'Rule id').argument('<title>', 'A short title in the rule\'s own language (at most 60 characters, no ellipsis)')
    .description('Give an untitled rule a real title; his words never change (sleep: from `learn list --untitled --json`)')
    .option('--base <eid>', 'The rule\'s base from `learn list --untitled --json` (required)')
    .option('--by <who>', 'sleep (a sleep run filling titles)')
    .option('--json', 'Machine-readable')
    .action((id: string, title: string, opts: { base?: string; by?: string; json?: boolean }) => print(learnTitle(id, title, opts, liveContext()), opts.json));
  learnCmd.command('undo').argument('<id>', 'Rule id').description('Undo a rule ("geri al"); the rule it replaced comes back')
    .action((id: string) => print(learnUndo(id, liveContext())));
  learnCmd.command('keep').argument('<id>', 'Rule id').description('Make a waiting rule active (needs his word about it)')
    .option('--quote <words>', 'His words in this chat keeping this rule (an agent must pass them)')
    .action((id: string, opts: { quote?: string }) => print(learnKeep(id, liveContext(), opts.quote)));
  learnCmd.command('drop').argument('<id>', 'Rule id').description('Drop a rule that waits for his word (needs his word about it)')
    .option('--quote <words>', 'His words in this chat dropping this rule (an agent must pass them)')
    .action((id: string, opts: { quote?: string }) => print(learnDrop(id, liveContext(), opts.quote)));

  learnCmd
    .command('edit')
    .argument('<id>', 'Rule id')
    .description('Edit a rule by id (never add a twin); --scope moves it')
    .option('--headline <text>', 'New headline')
    .option('--text <text>', 'New text')
    .option('--says <phrases>', 'New phrases, split by |')
    .option('--at <tag>', `${AT_TAGS.join('|')}`)
    .option('--when <sentence>', 'New situation sentence')
    .option('--doc <path>', 'New linked pattern')
    .option('--scope <scope>', 'Move to me, project or member (his shell only for a member rule)')
    .option('--member <slug>', 'With --scope member: the member whose store it moves to')
    .option('--base <eid>', 'The rule\'s base you read (`learn show` prints it); an agent must pass it')
    .option('--asked <text>', 'What he asked, in plain words (the stored form); an agent must pass it or --quote')
    .option('--from <ref>', 'His message behind the change, by its <owner-msg ref> (repeatable): the proof, never stored', collect, [])
    .option('--quote <words>', 'Older form: a piece of his message as typed (repeatable): the proof with --asked, else stored as given', collect, [])
    .option('--why <line>', 'What his words add, one line; an agent must pass it')
    .option('--by <who>', 'sleep (a sleep run improving a rule from his words)')
    .option('--paths <paths...>', 'Tag: the event paths it is loaded on (a tag-only edit needs no quote)')
    .option('--always', 'Tag: his own always/never rule')
    .option('--severity <level>', 'Tag: critical | high | normal | low')
    .option('--key <slug>', 'Tag: English slug')
    .option('--load-when <hint>', 'Tag: English hint of when to load it')
    .option('--for [kinds...]', 'Tag: the agents it is for (super child member global); none: derived again')
    .option('--run <id>', 'The sleep tagging run writing it')
    .action((id: string, opts: EditFlags & { for?: string[] | true }) => print(learnEdit(id, { ...opts, ...(opts.for === true ? { for: [] } : {}) } as EditFlags, liveContext())));

  learnCmd
    .command('move')
    .argument('<id>', 'Rule id')
    .description('Move a rule to another layer, keeping its id and his words (project, person, person-global)')
    .requiredOption('--to <layer>', 'project | person (your own layer in this project) | person-global (alias me)')
    .option('--run <id>', 'The sleep tagging run writing it')
    .action((id: string, opts: { to: string; run?: string }) => print(learnMove(id, opts.to, liveContext(), { run: opts.run })));

  learnCmd
    .command('log')
    .argument('<id>', 'Rule id')
    .description('Every change of a rule, newest first: old -> new, why and his words')
    .option('--json', 'Machine-readable')
    .action((id: string, opts: { json?: boolean }, cmd: { parent?: { opts(): { json?: boolean } } | null }) => {
      const out = learnLog(id, liveContext());
      if (wantsJson(opts, cmd) && out.code === 0) { console.log(JSON.stringify(out.changes ?? [], null, 2)); return; }
      print(out);
    });

  learnCmd
    .command('tidy')
    .description('Drop the waiting proposals that are no rule (an instruction for a job) or already a rule; never touches active rules')
    .option('--dry-run', 'Only list what it would drop')
    .option('--quote <words>', 'His words in this chat asking to clean them (an agent must pass them)')
    .action(async (opts: { dryRun?: boolean; quote?: string }) => print(await learnTidy(liveContext(), opts)));

  learnCmd
    .command('import')
    .argument('<file>', 'JSON list: [{scope, text, headline?, quote?, says?, at?, ticked?}]')
    .description('Import his approved list (ticked lines active, the rest proposed; by migration)')
    .action((file: string) => {
      let items: ImportItem[];
      try {
        const raw = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
        items = Array.isArray(raw) ? raw as ImportItem[] : ((raw as { rules?: ImportItem[] }).rules ?? []);
      } catch (e) { console.error(`REFUSED: ${(e as Error).message}`); process.exitCode = 1; return; }
      print(learnImport(items, liveContext()));
    });

  learnCmd
    .command('export')
    .description('Print a store as JSON (to carry his preferences to another Mac)')
    .option('--me', 'His preferences (default)')
    .option('--project', 'This project\'s rules')
    .action((opts: { me?: boolean; project?: boolean }) => {
      const ctx = liveContext();
      try {
        const ref = opts.project ? storeRef(ctx, 'project') : personalStoreRef(ctx.home);
        process.stdout.write(serializeStore(readStore(ref)));
      } catch (e) { console.error(`REFUSED: ${(e as Error).message}`); process.exitCode = 1; }
    });

  learnCmd
    .command('stats')
    .description('Each week\'s sayings of an already stored rule')
    .option('--weeks <n>', 'How many weeks', '4')
    .option('--json', 'Machine-readable')
    .action((opts: { weeks?: string; json?: boolean }) => {
      const n = Math.max(1, Math.min(52, Number.parseInt(opts.weeks ?? '4', 10) || 4));
      const out = learnStats(liveContext(), n);
      if (opts.json) console.log(JSON.stringify(out.weeks, null, 2));
      else for (const l of out.lines) console.log(l);
    });
}
