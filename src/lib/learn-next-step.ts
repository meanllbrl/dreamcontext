/**
 * The ONE builder of every `learn` refusal and hint that names a command (plan kural-oneri-kok,
 * Decision 6, invariant I2): each step names a command the same caller can run as printed, and every
 * value it needs (the rule id, its scope, its current base, its current text) comes from the rule's
 * own view. A table test (`learn-next-step.test.ts`) runs each printed step in a scratch vault and
 * checks it is not refused for the same reason.
 *
 * No runtime import of the rules store here: the store imports this module for its own hints.
 */
import type { RuleScope, RuleView } from './rules-store.js';

/** The placeholder slots an agent fills; a step's command is otherwise literal. */
export const SLOT_TEXT = '<the current text with his detail>';
export const SLOT_HEADLINE = '<at most 60 characters that carry the change>';
export const SLOT_QUOTE = '<what he asked, in plain words>';
export const SLOT_WHY = '<what his words add>';

/** The refusal of a near-twin in the same store: the reminder first, since it is the common case. */
export const TWIN_REFUSAL = 'this reads like a rule already stored. He reminded you of it, scolded you for breaking it or said it in other words: --same <id> (his words join it; tell him "this rule was already there, your words are added"). His new word changes or contradicts what it says: --replaces <id> (never to narrow it to this job, never across scopes). A different standing rule: --new. A word about this job only is no rule: do it, record nothing.';

export const JOB_REFUSAL = 'his words are an instruction for the job at hand, not a standing rule: do it, record nothing (no rule, no card). A design note (a colour, a button, a layout of what is being built) is that work\'s note: pass it to that work (its task: `dreamcontext tasks log <slug> "..."`). A filter on one report or list is that work\'s too; a lasting fact about the data goes to knowledge, never into the rules. A rule is what he says to hold beyond this job (always, never, from now on).';

/** Shell-safe double-quoted text for a printed command. */
export function q(s: string): string {
  return `"${s.replace(/(["\\$`])/g, '\\$1')}"`;
}

type V = Pick<RuleView, 'id' | 'scope' | 'text' | 'headline' | 'base'> & { member?: string; status?: RuleView['status'] };

export type NextStep =
  | { kind: 'refine'; rule: V; bySleep?: boolean }
  | { kind: 'stale-base'; rule: V; given: string }
  | { kind: 'headline-needed'; rule: V }
  | { kind: 'edit-needs'; rule: V; missing: string[] }
  | { kind: 'edit-his-field'; rule: V; fields: string[] }
  | { kind: 'edit-unverified'; rule: V }
  | { kind: 'edit-sleep-one'; rule: V }
  | { kind: 'edit-no-change'; rule: V }
  | { kind: 'twin'; rules: V[] }
  | { kind: 'unsure'; twin?: V }
  | { kind: 'unsure-changes'; rule: V }
  | { kind: 'replaces-other'; rule: V; flagScope: RuleScope; given: string }
  | { kind: 'replaces-flagless'; rule: V; flagScope: RuleScope }
  | { kind: 'refine-replaces'; rule: V }
  | { kind: 'new-unrelated'; given: string }
  | { kind: 'job' }
  | { kind: 'question' }
  | { kind: 'sleep-one' }
  | { kind: 'no-judge-unverified'; cause?: string }
  | { kind: 'invalid'; rule: V; reason: string }
  | { kind: 'hand-edit'; view: string; copy: string };

function named(v: V): string {
  return `${v.id} (${v.scope}${v.member ? ` ${v.member}` : ''}): "${v.text}"`;
}

function editCommand(v: V, o: { text?: string; headline?: boolean; bySleep?: boolean } = {}): string {
  return [
    `dreamcontext learn edit ${v.id} --base ${v.base}`,
    `--text ${q(o.text ?? SLOT_TEXT)}`,
    ...(o.headline ? [`--headline ${q(SLOT_HEADLINE)}`] : []),
    `--asked ${q(SLOT_QUOTE)} --why ${q(SLOT_WHY)}`,
    ...(o.bySleep ? ['--by sleep'] : []),
  ].join(' ');
}

/** A `run` card for his own shell: the change an agent may not make. */
function runCard(v: V, flags: string, why: string): string {
  const card = JSON.stringify({ type: 'run', id: `learn-edit-${v.id}`, command: `dreamcontext learn edit ${v.id} ${flags}`, why });
  return `Give him this step as a \`run\` card (a dream-view block): ${card}`;
}

export function learnNextStep(step: NextStep): string {
  switch (step.kind) {
    case 'refine':
      return `his words add a detail to ${named(step.rule)}, which stays true: improve that rule in place, never a second rule. Write its whole text with his detail, then run: ${editCommand(step.rule, { bySleep: step.bySleep })}. A new text over 60 characters also needs --headline ${q(SLOT_HEADLINE)} (every session receives the headline). He sees the change as old -> new on its card, with Geri al.`;
    case 'stale-base':
      return `${step.rule.id} changed since you read it (--base ${step.given} is not its newest change). Its text now: "${step.rule.text}". Write your change on this text and run again with --base ${step.rule.base}: ${editCommand(step.rule)}`;
    case 'headline-needed':
      return `the new text is over 60 characters, and every session receives the headline ("${step.rule.headline}"): pass a new one that carries the change, --headline ${q(SLOT_HEADLINE)}. Run: ${editCommand(step.rule, { headline: true })}`;
    case 'edit-needs':
      return `an agent's edit names what it read and why: ${step.missing.join(', ')} missing. Run: ${editCommand(step.rule)} (\`dreamcontext learn show ${step.rule.id}\` prints its base).`;
    case 'edit-his-field':
      return `an agent changes only a rule's text and headline; ${step.fields.join(', ')} is his to change. ${runCard(step.rule, step.fields.map((f) => `--${f} "<new value>"`).join(' '), 'a rule\'s scope, situation, tag or link is changed by its owner')}`;
    case 'edit-unverified':
      return `his words were not found in this conversation: name his message (--from <its owner-msg ref>) beside --asked, or give him the change as a \`run\` card. Run: ${editCommand(step.rule)}`;
    case 'edit-no-change':
      return `nothing changed: ${named(step.rule)} already says this, so no edit was written. If he only said it again, record it as a saying: --scope ${step.rule.scope} --same ${step.rule.id} (his words join it; tell him "this rule was already there, your words are added").`;
    case 'edit-sleep-one':
      return `one occasion waits for the next sleep: nothing was changed on ${step.rule.id}. A word he said on two occasions, or with "remember", improves it then.`;
    case 'twin':
      return [TWIN_REFUSAL, ...step.rules.map((v) => `  ${v.id}  ${v.status ?? 'active'}  ${v.scope}  "${v.text}"`)].join('\n');
    case 'unsure':
      return step.twin
        ? `the rule judge is unsure: record nothing. If he only said ${named(step.twin)} again: --scope ${step.twin.scope} --same ${step.twin.id}.`
        : 'the rule judge is unsure his words are a standing rule: record nothing (no rule, no card). Said again, or with "remember", it lands.';
    case 'unsure-changes':
      return `the rule judge is unsure: record nothing, unless his word plainly changes ${named(step.rule)}: then --scope ${step.rule.scope} --replaces ${step.rule.id}; if he only said it again: --scope ${step.rule.scope} --same ${step.rule.id}.`;
    case 'replaces-other':
      return `his words change ${named(step.rule)}, not ${step.given}: --replaces ${step.rule.id}${step.rule.scope !== step.flagScope ? ` --scope ${step.rule.scope}` : ''}.`;
    case 'replaces-flagless':
      return `his words change or contradict ${named(step.rule)}: two rules saying opposite things cannot both stand. --replaces ${step.rule.id}${step.rule.scope !== step.flagScope ? ` --scope ${step.rule.scope}` : ''} (the old one stays in the history), or --same ${step.rule.id} if he only said it again.`;
    case 'refine-replaces':
      return `it only adds to ${named(step.rule)}, which stays true as it is: never --replaces it. For this ${step.rule.scope === 'member' ? 'member' : 'narrower scope'}: --new (it rides beside it). His word about this job only: do it, record nothing.`;
    case 'new-unrelated':
      return `the rule judge finds it unrelated to ${step.given}: it replaces nothing. A different standing rule: --new.`;
    case 'job':
      return JOB_REFUSAL;
    case 'question':
      return 'the rule text is a question: a question he asks is never a rule. Answer it, record nothing.';
    case 'sleep-one':
      return 'one occasion waits for the next sleep: nothing recorded. A word he said on two occasions, or with "remember", lands then.';
    case 'no-judge-unverified':
      return `the rule judge did not answer${step.cause ? ` (${step.cause})` : ''} and his words were not found in this conversation: nothing recorded. Say it again later.`;
    case 'invalid':
      return `${step.rule.id} is invalid (${step.reason}): it is fixed at his own shell. ${runCard(step.rule, `--text ${q(step.rule.text || '<the rule>')}`, 'an invalid rule is fixed by its owner')}`;
    case 'hand-edit':
      return `The view ${step.view} was edited by hand. The edit is not applied; it is kept at ${step.copy}. Change a rule with \`dreamcontext learn edit <id>\` (\`learn show <id>\` prints its --base).`;
  }
}
