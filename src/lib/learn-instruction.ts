/**
 * The ONE source of when an agent calls `dreamcontext learn`, and with which flag (owner 2026-11-25:
 * "şu project rule öğrenme işi hep saçma sapan önerilerle geliyor"; Doc's diagnosis §3a).
 *
 * The same paragraph lived in six places, and all of them read a reminder ("abicim yayına gitmemiş tek
 * iş olmayacak") as a new rule: the trigger said "a correction of a habit you repeat", and `--same`
 * versus `--replaces` was one word apart ("a later word wins"). The agent retired the old rule with
 * `--replaces`, narrowed to that day's funnels, and told him "saved as a permanent rule"; he undid it.
 *
 * The code surfaces (chat-surface, the Super's brief, Codex's AGENTS.md block) import these strings;
 * the static files (`src/templates/CLAUDE.md`, `skill/SKILL.md`, `skill/references/knowledge-and-recall.md`)
 * carry {@link LEARN_WHEN} and {@link LEARN_CORE} word for word, pinned by `learn-judge.test.ts`.
 */

/** When: a rule that outlives this job; a correction counts only when no rule covers it yet. */
export const LEARN_WHEN = 'He states a rule that outlives this job (always, never, from now on, or a correction of a habit you repeat that no rule covers yet), "remember" said or not';

/** Which flag, and what is never a rule. */
export const LEARN_CORE = 'A reminder or a scolding about a rule you have is `--same <id>` (his words join it; tell him "this rule was already there, your words are added"), never a new rule or `--replaces <id>`; that only when his word changes or contradicts the old rule, never to narrow it to the job at hand, never across scopes. A word naming this job\'s things (this page, PR) or a design note (colour, layout) is the job\'s: do it, never record it. Unsure: do not record. His word adds a detail to a rule you have: improve it with the `learn edit` command learn prints, never a second rule. A question he asks is never a rule. His words are never stored: `--asked` is what he asked, shortest, full meaning; `--from` his `<owner-msg ref>`.';

/**
 * {@link LEARN_CORE} for the lean surface a Super child reads (its size is pinned under half of the
 * full surface); the full one rides the chat surface, the Super's brief and every static file.
 */
export const LEARN_CORE_SHORT = 'A reminder or scolding about a rule you have is `--same <id>`, never a new rule or `--replaces <id>` (only for a changed or contradicted rule, never to narrow it, never across scopes). A word naming this job\'s things or a design note is the job\'s: do it, never record it. Unsure: do not record. `--asked` what he asked (short, full meaning), never his words.';
