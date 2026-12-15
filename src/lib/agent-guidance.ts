/**
 * Guidance lines that must read the same wherever a sub-agent meets them.
 *
 * The SubagentStart briefing and the `dreamcontext-agent-core` skill both
 * teach recall and task creation. Two hand-written copies drifted before (the
 * briefing taught `tasks create --status pending`, a status that does not
 * exist, and no `-w`, which the CLI requires), so the text lives here once and
 * a test pins the skill file to it verbatim.
 */

/** When to run recall, and `guide` before work on an area. */
export const RECALL_GUIDANCE =
  'RECALL: before Glob/Grep on any "where / why / what do we know about X" question, run '
  + '`dreamcontext memory recall "<keywords>"` (every channel and connected projects; narrow with '
  + '`--types <csv>` or `--level 2|3`). Before work on an area, '
  + '`dreamcontext guide <path>` prints its rules and patterns.';

/** The one task-creation command a sub-agent should copy. */
export const TASK_CREATE_GUIDANCE =
  'To create a task: `dreamcontext tasks create "<short sentence naming the outcome>" '
  + '-w "<why it matters>" -p <priority>`. The why is mandatory; log progress with '
  + '`dreamcontext tasks log <slug> "<what was done>"`.';

/** The live write door's one line (plan hafiza-yeni-yon C6): every surface renders this constant. */
export const MEMORY_WRITE_LINE =
  'Learned something lasting (a fact, a decision, a changed value, a confirmed guess)? Write it now: '
  + 'dreamcontext memory write "<one line>" --kind <fact|decision|value>. A changed value: add '
  + '--supersedes <id> --because "<why>". A rule he states still goes through learn.';

/**
 * The briefing's budget-note recovery sentence. Unlike the snapshot's, it does
 * not claim every demoted item keeps its path: at the floor, features and
 * knowledge are named or counted without one.
 */
export const BRIEFING_RECOVERY_NOTE =
  'Demoted items are named or counted above, not always with a path: '
  + '`dreamcontext memory recall "<keywords>"` and `dreamcontext knowledge index` recover the rest.';
