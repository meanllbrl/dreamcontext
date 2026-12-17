/**
 * V1 copy (plan hafiza-v2-ayar C2): 8a99127b4's `memoryTaggingBrief` from cli/commands/memory-tag.ts.
 * A V1 brain's `sleep start` names the four specialists that tag, as 0.50.5 did; V2 names the
 * one sleep coordinator.
 */

/** The lines `sleep start` gives the specialists for this cycle's tagging pass (decision 15). Pure. */
export function memoryTaggingBrief(run: string, untagged: number, total: number): string[] {
  if (untagged === 0) {
    return [`Memory tagging (run ${run}): every memory carries an event path. A re-tag, move or dedupe still goes through the CLI with \`--run ${run}\`.`];
  }
  return [
    `Memory tagging (run ${run}): ${untagged} of ${total} memories carry no event path yet. Work list: \`dreamcontext memory index --untagged --json\`. sleep-state tags core and person-file bullets and every rule; sleep-product tags knowledge, feature and pattern files. Give both the run id.`,
    `  Every write through the CLI with \`--run ${run}\`: rules \`dreamcontext learn edit <id> --paths <path...> --run ${run}\`; bullets and files \`dreamcontext memory tag <id> --paths <path...> --run ${run}\`; layer moves \`dreamcontext learn move <id> --to person|project --run ${run}\`; one home per principle \`dreamcontext memory dedupe <bullet id> --keep <rule id> --run ${run}\`.`,
    '  A pass cut off halfway resumes next sleep from the same list (a record already on its paths is not written again). Nothing waits for a yes: `sleep done` lists every change with its Undo.',
  ];
}
