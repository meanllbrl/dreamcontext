/**
 * plan-review-rules — the three texts the planning loop hands out, in one place.
 *
 * Measured on three long plans (Telegram 30 rounds, Apps 16 + 12; task
 * planlama-dongusu-sinif-bazli-…, 2026-11-08): the planner was the weak link (42% of the
 * findings after round 1 were holes the previous fix opened), then the review handoff (each
 * lens saw only its own findings, summarized; prompts named the section to look at), then
 * uncalibrated severity. These texts carry the answer to each:
 *
 *   PLAN_REVIEW_RULES     what every lens is told, every round, by `dreamcontext plan packet`.
 *                         The packet is their only home: agents/goal-plan-reviewer.md points
 *                         at it and tells a lens with no packet to ask for one (a second copy
 *                         cost every dispatch ~550 tokens; tests/unit/plan-review-rules.test.ts).
 *   PLAN_REVISION_RECIPE  what `plan status` prints to the planner before a revision: fix the
 *                         class, not the sentence, and rewrite the plan whole.
 *   PLAN_STOP_CARD        the three options of a stop card, in the owner's language. The lead
 *                         asks them as an owner card; a Super Agent never answers it.
 */

import { PRODUCT_NATURE_GATE } from './code-review-rules.js';

export const PLAN_REVIEW_RULES = `## Plan review rules

- Review the WHOLE plan snapshot the packet names, not only its Changes. Verify each claim
  against the code at the base the plan's Environment names, and read every file it cites.
- Read every lens's raw reviews from the previous round and the plan's Changes. A decision
  the plan attributes to the owner is never a finding (a Critical against it is an owner
  question, said as one). Every other decision and Out of scope line is the planner's: check
  its reason against the code; a wrong reason is a finding. Do not invent problems; confidence
  over coverage.
- First line exactly \`SOLID\` or \`NEEDS_WORK\` (the pragmatist: \`PROPOSALS\`).
- The critic's second line, when the plan adds a thing beside existing ones (a tool, a model, a
  screen, a row): open the closest one's code and write \`siblings: <it, file:line> | <every
  control and value it gives the user> | <those the new one lacks>\`. Each one lacking that
  could work on the new one is a Major (kind: criteria) unless the summary the owner reads or
  the \`Owner told left out:\` line names it, with a true reason; Out of scope alone does not
  tell them.
- Then the FULL current list of blocking findings. Re-state every one of YOUR open ids that is
  still open with its id; a new finding gets \`new\`. One line each, then its evidence:
  \`<k>. [Critical|Major] id: <id|new> | class: <name> | kind: <premise|contract|security|criteria|map> | <the invariant violated>\`
  then \`file:line\` or a quote, and an optional \`Suggestion:\`. Number the list 1, 2, 3… once
  (never restart per level).
- Close each of YOUR open ids you no longer hold with one line: \`closed: <id> | <why>\`. An own
  open id neither re-stated nor closed rejects the review. Other lenses' ids are theirs: you
  may mention them, only the owning lens closes one.
- \`class\` is the invariant violated, not the spot. Reuse a name from the known classes when it
  fits, so a recurring problem is seen as one.
- Major ONLY when the fix changes a contract, a gate, a criterion, the wave map or the
  approach. Critical: it would ship a security hole, lose data or build the wrong thing. A fix
  local to one file is a build note, never blocking.
- After the blocking list: a \`Build notes\` heading (non-blocking, one line each), then a
  \`Non-blocking\` heading for Minor and Nit, one line each.
- \`SOLID\` means no blocking finding; still close your open ids.
- After a split, each moved id of yours is owed: \`closed: <id> | cut\` when the plan no longer
  carries that part, else re-state it. An id closed \`cut\` whose problem comes back is \`new\`.
- The pragmatist never blocks: after \`PROPOSALS\`, one line each
  \`- cut|defer|premise: <what> | <why> | <what it removes>\`. They go to the owner.

${PRODUCT_NATURE_GATE}`;

export const PLAN_REVISION_RECIPE = `## Revise by class, not by finding

1. For each open finding take its CLASS (the invariant), not its sentence.
2. Sweep every place in the plan where that invariant applies, not only the spot named.
3. Fix it at the one layer that covers all of them (one gate, one contract), never a patch per site.
4. A reviewer's Suggestion is a hypothesis: verify it against the code before adopting it.
5. Read every file the revision newly cites. A decision whose reason a review or a measurement
   proved wrong is decided again, never kept with the reason dropped.
6. Rewrite plan.md WHOLE: no amendment layers, superseded text deleted.
7. Replace \`## Changes in this revision\` with what changed and why (and any \`redesign:\` or
   \`split:\` line the status asks for). Minors go to Build notes, never into reviewed text.`;

/**
 * What `plan status` prints at the round ceiling (slowness audit fix #7, 2026-12-05): the
 * planner decides what three rounds left open, writes each decision down, and goes. No owner
 * card: a call the planner can make is never his (rule 4wvu6qn4sl).
 */
export const PLAN_SETTLE_RECIPE = `## Settle at the round ceiling: decide, write it down, go

1. For each open id (Majors only: an open Critical stops the plan for the owner instead),
   decide what the plan does about it: fix it in the plan, cut the part that carries it (name
   it under Out of scope as a follow-up; one the owner would see missing is told to them first, then
   joins \`Owner told left out:\`), or keep the plan as is and say why the risk is acceptable.
2. Rewrite plan.md whole with the decisions in the body (one whose reason proved wrong is
   decided again), and add a \`## Settled after review\` section: one line per open id,
   \`settled: <id> | <what the plan now does and why>\`.
3. Run \`dreamcontext plan settle <plan>\`: it checks every open id has a filled line (a
   pasted placeholder does not count) and ends the
   review loop. The settled revision is what \`plan link\` writes into the task, marked as
   not re-reviewed, so the build's code review reads those parts with care.`;

/** The stop card's options, in the owner's language (he reads the card, not the CLI). */
export const PLAN_STOP_CARD = {
  narrow: { label: 'Daralt', detail: 'Bu sınıfı taşıyan özelliği plandan çıkar, takip görevi aç. Kalan plan bir tur daha incelenir.' },
  split: { label: 'Böl', detail: 'Açık sınıfı taşıyan parçayı bu plandan kes ve bir takip görevine taşı (bulguları kriter olur). Bu plan onsuz yeniden yazılır ve bir kez daha incelenir.' },
  continue: { label: 'Devam', detail: 'Bu plan için tur sınırı kalkar. Bir sınıf yine tekrar ederse plan yine durur.' },
} as const;
