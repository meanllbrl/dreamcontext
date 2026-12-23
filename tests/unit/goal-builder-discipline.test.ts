import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAN_OUT_RECIPE, GOAL_LIVE_RECIPES } from '../../src/lib/develop-recipe.js';
import { BUILDER_BRIEF, NO_CHECK_BUILDER_RULES } from '../../src/lib/builder-brief.js';
import { BUILDER_NO_BACKGROUND_ENV } from '../../src/lib/builder-tools.js';
import { modeBriefing } from '../../src/server/chat-modes.js';
import { PLANNER_BRIEF, PLAN_SHAPE_RULES, USER_FACING_PLAN_RULES } from '../../src/lib/planner-brief.js';

/**
 * How a `claude -p` builder runs its checks, how it ends, and who runs the heavy steps.
 *
 * Paid for on 2026-10-04 (/tmp/goal-wb-agent): two builders hit the Bash tool's 600 s timeout
 * under load, the tool MOVED the check to the background, and each ended its turn on "Waiting
 * for the full unit suite…" / "Type-checks are still running". In `claude -p` the process exits
 * with the turn, so the notification never came: each looked hung for ~39 min, then closed
 * `success` with no report, leaving its type-checker running. Meanwhile three builders each ran
 * the full suite and both type-checks at once: load 50-107 on 8 cores, and an integration
 * suite that is 42/42 on a quiet machine went red on 29 timeouts.
 *
 * The fix lives in several carriers that must agree: the printed builder brief (all a `-p`
 * builder ever reads), the implementer agent file, the goal-skill orchestrator (spawn env,
 * sentinel check, gate policy, load check) and Develop mode's recipe + briefing. The tools
 * themselves (`dreamcontext builder load|heavy|report`) are tested in builder-tools.test.ts.
 */

const ROOT = join(fileURLToPath(import.meta.url), '..', '..', '..');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf-8');
const SKILL = read('skill-goal-skill', 'SKILL.md');
const IMPL = read('agents', 'goal-implementer.md');
const PLANNER = read('agents', 'goal-planner.md');
const PLAN_REVIEWER = read('agents', 'goal-plan-reviewer.md');
const ROUTER = read('agents', 'review-router.md');
const MULTI_REVIEW = read('skill-multi-review', 'SKILL.md');

/**
 * A section of a markdown file, from its heading to the next heading of the same level. A
 * missing heading yields '' instead of throwing, so each test reports its own failure instead
 * of the whole file failing to collect.
 */
function section(doc: string, heading: string): string {
  const at = doc.indexOf(heading);
  if (at === -1) return '';
  const level = heading.match(/^#+/)![0];
  const next = doc.indexOf(`\n${level} `, at + heading.length);
  return doc.slice(at, next === -1 ? undefined : next);
}

/** Every `claude -p` command in a text, joined across `\` continuations. */
function claudeCommands(text: string): string[] {
  return text.replace(/\\\n\s*/g, ' ').split('\n').filter((l) => /\bclaude -p\b/.test(l) && !/^\s*[|>-]/.test(l));
}

const SENTINEL = '## <TaskId> report';
const NO_BACKGROUND = [/run_in_background/, /no (trailing )?`?&`?[,)]/, /nohup/, /Monitor/];
const NOT_YOURS = [/full\s+(unit\s+)?suite/, /build/, /compiled/, /generator|gen:\*/];
const WRITE_FLAGS = '--permission-mode acceptEdits --allowedTools "Write" "Edit" "Bash"';

describe('the builder brief: printed from the CLI, the only thing a -p builder reads', () => {
  it('is a goal-live recipe', () => {
    expect(GOAL_LIVE_RECIPES['builder-brief']).toBe(BUILDER_BRIEF);
  });

  // 2026-10-11 evening: every builder, goal-skill's too, writes its tests and runs none; the
  // orchestrator runs one `builder test` per wave. The hand-run heavy-locked checks are retired.
  it('the no-check rules: write the tests, run none of them, never background, report what is outside', () => {
    expect(NO_CHECK_BUILDER_RULES).toMatch(/Write the tests for the code you write/);
    expect(NO_CHECK_BUILDER_RULES).toMatch(/run\s+none of them: no test runner, no type-check, no build/);
    expect(NO_CHECK_BUILDER_RULES).toMatch(/The lead or orchestrator\s+that started you runs one type-check and test pass for the whole wave/);
    for (const re of NO_BACKGROUND.slice(0, 3)) expect(NO_CHECK_BUILDER_RULES).toMatch(re);
    expect(NO_CHECK_BUILDER_RULES).toMatch(/never end your turn "waiting"/);
    expect(NO_CHECK_BUILDER_RULES).toMatch(/outside your files is reported,\s+never fixed/);
  });

  it('the goal-skill brief carries the no-check rules and ends on the sentinel', () => {
    expect(BUILDER_BRIEF).toContain(NO_CHECK_BUILDER_RULES);
    expect(BUILDER_BRIEF).toContain(`Your final message starts with the exact heading \`${SENTINEL}\``);
    expect(BUILDER_BRIEF).toMatch(/You are NO LONGER the planner/);
    expect(BUILDER_BRIEF).toMatch(/never call dreamcontext goal-live/);
    expect(BUILDER_BRIEF).toMatch(/In an EXECUTION: lead run you build every wave in turn/);
    // The retired hand-run checks do not creep back.
    expect(BUILDER_BRIEF).not.toMatch(/builder heavy --/);
    expect(BUILDER_BRIEF).not.toMatch(/Your checks:/);
  });

  it('it names no repo-specific command: a skill pack ships to every project', () => {
    for (const word of ['dashboard', 'build:cli', 'gen:cli-manifest', 'npx tsc']) expect(BUILDER_BRIEF).not.toContain(word);
  });
});

describe('goal-skill: every builder runs without background tasks, with its write flags', () => {
  const builderLines = claudeCommands(SKILL).filter((l) => /--fork-session|--resume <implId>/.test(l));

  it('the extractor finds the fork, the live-snippet forks and the sentinel resume', () => {
    expect(builderLines.length).toBeGreaterThanOrEqual(3);
  });

  it('each one is spawned with CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 and the write flags', () => {
    for (const l of builderLines) {
      const runs = l.split(/ & (?=CLAUDE_CODE|claude)/);
      for (const r of runs) {
        expect(r, r).toContain(BUILDER_NO_BACKGROUND_ENV);
        expect(r, r).toContain(WRITE_FLAGS);
        expect(r, r).toMatch(/> "\$RUN\/[^"]+\.json"/);
      }
    }
  });

  // 2026-11-12 (gece-duzeltme B7 + B8, OR-13): the lineage runs at medium, the owner's builder rule.
  it('one identity for the whole lineage: planner, forks and resumes all run opus at effort medium', () => {
    expect(SKILL).not.toMatch(/--model sonnet/);
    expect(SKILL).not.toMatch(/<tier-model>/);
    for (const l of builderLines) for (const r of l.split(/ & (?=CLAUDE_CODE|claude)/)) expect(r, r).toContain('--model opus --effort medium');
    const plannerLines = claudeCommands(SKILL).filter((l) => /--session-id <plannerId>|--resume <plannerId> "/.test(l));
    for (const l of plannerLines) {
      expect(l, l).toContain('--model opus --effort medium');
      expect(l, l).toContain(BUILDER_NO_BACKGROUND_ENV);
    }
    expect(SKILL).toMatch(/\*\*One identity for the whole lineage, always\.\*\*/);
    // A fork does not "keep the planner's settings" by itself: effort comes from the flag.
    for (const doc of [SKILL, IMPL, PLANNER]) expect(doc).not.toMatch(/keeps? the planner's settings/);
    expect(IMPL).toMatch(/`--model opus --effort medium`, passed on every fork and resume/);
    expect(PLANNER).toMatch(/ONE identity, `--model opus --effort medium`/);
  });

  it('rule 3b: an implementer resume (next wave, every FAIL route) carries the write flags and a message file', () => {
    const mechanics = section(SKILL, '### Builder session mechanics');
    const r3b = mechanics.slice(mechanics.indexOf('3b. **Resume an implementer**'), mechanics.indexOf('4. **Re-fork'));
    expect(r3b).toContain('claude -p --resume <implId> "$(cat "$RUN/<TaskId>-r<N>.md")"');
    expect(r3b).toContain(WRITE_FLAGS);
    expect(r3b).toMatch(/the next wave of an `EXECUTION: lead` run, and every FAIL\s+route/);
    const phase4 = section(SKILL, '### Phase 4');
    expect(phase4).toMatch(/next wave \("Build wave N: <criteria, files>", mechanics rule 3b\)/);
    expect(phase4).toMatch(/`--resume` \(mechanics rule 3b\) on the \*\*specific owning implementer\*\*/);
    expect(section(SKILL, '### Phase 5')).toMatch(/\(mechanics rule 3b\)/);
    expect(section(SKILL, '### Phase 6')).toMatch(/\(mechanics\s+rule 3b\)/);
  });

  it('the planner never gets write flags', () => {
    const plannerLines = claudeCommands(SKILL).filter((l) => /--session-id <plannerId>|--resume <plannerId> "/.test(l));
    expect(plannerLines.length).toBeGreaterThanOrEqual(2);
    for (const l of plannerLines) expect(l, l).not.toContain('--permission-mode');
  });

  it('the fork prompt is the printed brief read from a file, never retyped', () => {
    expect(SKILL).toContain('"$(cat "$RUN/brief-<TaskId>.md")"');
    expect(SKILL).toMatch(/`dreamcontext goal-live recipe builder-brief`/);
    expect(SKILL).toMatch(/Never retype it/);
  });
});

describe('goal-skill: the orchestrator asks every exiting builder whether it reported', () => {
  const mechanics = section(SKILL, '### Builder session mechanics');
  const rule6 = mechanics.slice(mechanics.indexOf('6. **Check the report sentinel'));

  it('rule 6 runs dreamcontext builder report on the run\'s own output', () => {
    expect(rule6).toContain('dreamcontext builder report "$RUN/<TaskId>-r<N>.json" <TaskId>');
    for (const v of ['reported', 'unfinished', 'stopped', 'missing']) expect(rule6).toContain(`**\`${v}\`**`);
  });

  it('unfinished → ONE resume with the fork\'s flags; a usage limit is a pause', () => {
    expect(rule6).toMatch(/Resume it ONCE, with the same flags it was forked\s+with/);
    expect(rule6).toContain('"Finish what you were building and write your final report now."');
    expect(rule6).toMatch(/usage limit is a pause/);
  });

  it('a second miss is bounded: one builder test on its files, re-fork once, then escalate', () => {
    expect(rule6).toMatch(/\*\*Second miss, then escalate\.\*\*/);
    expect(rule6).toMatch(/ONE `dreamcontext builder test <slug> --wave N --related\s+<its owned files>`/);
    expect(rule6).not.toMatch(/builder\s+heavy/);
    expect(rule6).toMatch(/re-fork it once from the planner with the exact FAIL lines/);
    expect(rule6).toMatch(/in a lead run\s+the re-fork's brief is the current wave, and it replaces `impl` in the registry/);
    expect(rule6).toMatch(/ESCALATE to the user/);
  });

  it('the on-disk check still follows the sentinel', () => {
    expect(rule6).toMatch(/rule 5 \(`git status --porcelain`/);
  });
});

describe('goal-skill: light wave gates, one heavy final gate, nothing run twice', () => {
  const phase4 = section(SKILL, '### Phase 4');
  const FINAL_GATE = [/the tests of the whole diff/, /`build` \/ `build:cli`/, /CLI-spawn and integration tests it touches/, /`gen:\*`/, /gen:cli-manifest/, /browser verification/];

  it('no line anywhere still promises a build+test gate between waves', () => {
    expect(SKILL).not.toMatch(/build\s*\+\s*test gate/i);
  });

  it('the wave gate is type-checks + the wave\'s tests, run once by the orchestrator through the lock', () => {
    expect(phase4).toMatch(/\*\*Wave gate = the type-checks \+ this wave's tests, run once by you\.\*\*/);
    expect(phase4).toContain('dreamcontext builder test <slug> --wave N --related <every path the wave changed>');
    expect(phase4).toMatch(/with exactly its FAIL lines/);
    expect(phase4).toContain('builder test <slug> --wave N --failed --related <files the fix changed>');
  });

  it('the final gate lists every heavy step, after the last wave and before Phase 5', () => {
    const heavy = phase4.slice(phase4.indexOf('**Heavy steps run once, at the final gate**'));
    expect(heavy).toMatch(/after the last wave and before Phase 5/);
    for (const re of FINAL_GATE) expect(heavy).toMatch(re);
  });

  it('never twice: the final gate builds before what needs the build, Phase 6 cites it instead of re-running', () => {
    expect(phase4).toMatch(/\*\*Never twice\.\*\* The final gate runs every heavy step the change needs, in dependency\s+order/);
    expect(phase4).toMatch(/the build first whenever integration tests or a browser check need compiled\s+output/);
    expect(phase4).toMatch(/cited from the final gate's logged\s+command and output/);
    expect(phase4).not.toMatch(/left to Phase 6/);
    expect(section(SKILL, '## Hard rules')).toMatch(/the build before anything that needs compiled output/);
    expect(section(SKILL, '### Phase 6')).toMatch(/cite that logged run instead of running it again/);
  });

  it('only a planner-marked compiled artifact pulls a build forward', () => {
    expect(SKILL).toMatch(/\*\*Compiled artifacts marked\.\*\*/);
    expect(phase4).toMatch(/marked with a compiled artifact/);
  });

  it('the flow diagram draws both gates', () => {
    const flow = SKILL.slice(SKILL.indexOf('```mermaid'), SKILL.indexOf('```', SKILL.indexOf('```mermaid') + 3));
    expect(flow).toMatch(/GATE\{wave gate, orchestrator once: type-checks \+ the wave's tests\}/);
    expect(flow).toMatch(/FG\{final gate, once, load below cores: tests of the whole diff, build, generators, browser; the full suite only at a release cut\}/);
    expect(flow).toMatch(/FG -->\|PASS\| P5/);
  });

  it('the hard rules agree', () => {
    const hard = section(SKILL, '## Hard rules');
    expect(hard).toMatch(/per-wave gates are the\s+type-checks \+ the wave's tests/);
    expect(hard).toMatch(/\*\*Heavy steps run once, at the final gate\*\*/);
    expect(hard).toContain(BUILDER_NO_BACKGROUND_ENV);
    expect(hard).toContain(SENTINEL);
  });
});

describe('goal-skill: load-aware waves, orphans reaped, a bounded wait for quiet', () => {
  const phase4 = section(SKILL, '### Phase 4');
  const phase6 = section(SKILL, '### Phase 6');

  it('checks the load with the CLI, not a locale-sensitive uptime parse', () => {
    expect(phase4).toContain('dreamcontext builder load --reap');
    expect(SKILL).not.toMatch(/sysctl -n hw\.ncpu/);
    expect(SKILL).not.toMatch(/awk -F'load averages/);
  });

  it('quiet → every lane of a fan-out wave at once; busy → 2 builders at a time; no fixed cap of 3', () => {
    expect(phase4).toMatch(/`quiet` = start every lane of a fan-out wave at once/);
    expect(phase4).toMatch(/`busy` = \*\*2 builders at a time\*\*/);
    expect(SKILL).not.toMatch(/Max ~?3 concurrent implementers/);
  });

  it('waits for quiet at most 15 minutes, then runs throttled and records the load', () => {
    expect(phase4).toMatch(/for at most 15 minutes/);
    expect(phase4).toMatch(/run it anyway, through the heavy lock with at most 2 test workers/);
    expect(phase4).toMatch(/record the load line next to the results/);
    expect(phase4).toMatch(/timeout under load is\s+not "the code is broken"/);
  });

  it('the validator is dispatched after the same load check', () => {
    expect(phase6).toMatch(/Run `dreamcontext builder load --reap` first and dispatch on `quiet`/);
  });

  it('a command method is run once by the orchestrator; the validator drives manual and browser checks', () => {
    expect(phase6).toMatch(/\*\*A command\*\* \(a test suite, a build, a script\): run it yourself, ONCE/);
    expect(phase6).toMatch(/The command's\s+real output IS the evidence/);
    expect(phase6).toMatch(/\*\*Manual, or a browser check\*\*: dispatch \*\*one\*\* `goal-validator` \(opus, clean\s+context\)/);
    expect(phase6).toMatch(/screenshots and a video of the\s+flow/);
  });
});

describe('goal-implementer: the agent file says what the brief says', () => {
  const cli = section(IMPL, '## Running as a CLI builder session');
  const output = section(IMPL, '## Output');

  it('forbids every way of backgrounding anything', () => {
    for (const re of NO_BACKGROUND) expect(cli).toMatch(re);
    expect(cli).toContain(BUILDER_NO_BACKGROUND_ENV);
  });

  it('never ends its turn "waiting"', () => {
    expect(cli).toMatch(/Your turn never ends "waiting"/);
    expect(cli).toMatch(/FAILED run/);
  });

  it('runs no checks: it writes its tests, the orchestrator\'s builder test runs them', () => {
    expect(cli).toMatch(/\*\*Checks are not yours\.\*\*/);
    expect(cli).toMatch(/run none of them: no test runner, no type-check, no build/);
    expect(cli).toContain('`dreamcontext builder test`');
    expect(cli).not.toMatch(/builder heavy --/);
    const notYours = cli.slice(cli.indexOf('**Not yours'));
    for (const re of NOT_YOURS) expect(notYours).toMatch(re);
  });

  it('in a lead run it is the one implementer, resumed wave by wave, on opus', () => {
    expect(cli).toMatch(/In an `EXECUTION: lead` run you are the only implementer/);
    expect(cli).toMatch(/each later wave arrives as a resume/);
    expect(IMPL).toMatch(/^model: opus$/m);
  });

  it('starts its final message with the sentinel heading', () => {
    expect(output).toContain(`**starts with the exact heading \`${SENTINEL}\`**`);
  });

  it('no longer waits on a "build+test" gate', () => {
    expect(IMPL).not.toMatch(/build\s*\+\s*test/i);
  });
});

describe('Develop fan-out (opt-in since 2026-10-11): builders run no checks, the lead checks once per wave', () => {
  it('the briefing\'s wave check is type-checks + the wave\'s tests, heavy steps once at the end', () => {
    const brief = modeBriefing('develop', { worktreeAllowed: false });
    expect(brief).not.toMatch(/build\s*\+\s*test/i);
    expect(brief).toMatch(/the type-checks \+\s+that wave's tests/);
    expect(brief).toMatch(/builds and generators run once,\s+at the end/);
  });

  it('its builder brief carries the no-check rules verbatim and the sentinel', () => {
    const builder = FAN_OUT_RECIPE.slice(FAN_OUT_RECIPE.indexOf('BUILDER: "'), FAN_OUT_RECIPE.indexOf('REVIEWER: "'));
    expect(builder).toContain(NO_CHECK_BUILDER_RULES);
    expect(builder).not.toMatch(/builder heavy -- <command>/);
    expect(builder).toMatch(/starts with the exact heading '## wN-L report'/);
    expect(builder).toMatch(/files changed:/);
    expect(builder).toMatch(/outside my files:/);
  });

  it('an exited builder that did not report is resumed once; wait says so', () => {
    expect(FAN_OUT_RECIPE).toContain('dreamcontext builder wait "$S"');
    expect(FAN_OUT_RECIPE).toMatch(/`unfinished` \(no report\) = resume it ONCE/);
  });

  it('load-aware waves, one check through the lock, the final check before closing', () => {
    expect(FAN_OUT_RECIPE).not.toMatch(/Build \+ test/);
    const wave = FAN_OUT_RECIPE.slice(FAN_OUT_RECIPE.indexOf('### 2c.'), FAN_OUT_RECIPE.indexOf('Per lane L'));
    expect(wave).toContain('dreamcontext builder load --reap');
    expect(wave).toMatch(/`busy` \(1-min load above the core count\) = 2 lanes at a time this wave/);
    expect(FAN_OUT_RECIPE).toMatch(/through\s+the heavy lock/);
    const final = FAN_OUT_RECIPE.slice(FAN_OUT_RECIPE.indexOf('## 3.'), FAN_OUT_RECIPE.indexOf('## 4.'));
    expect(final.indexOf('dreamcontext builder load --reap')).toBeGreaterThan(-1);
    expect(final.indexOf('dreamcontext builder load --reap')).toBeLessThan(final.indexOf('goal-live phase done'));
    expect(final).toMatch(/for at most 15 min/);
    expect(final).toMatch(/A run's own\s+proof is the tests of its whole diff, the type checks and the build; the full suite is not\s+a run's check\. It runs once per release cut, after its build/);
  });
});

// ── One doctrine (owner, 2026-10-11 evening) ────────────────────────────────────────────────
// The plan decides how the work runs; only serious findings cost a review round; every
// builder is an Opus fork of the planner; Develop's description in this pack is current.
describe('goal-skill and its agents: the plan decides, severity bounds the review', () => {
  const phase1 = section(SKILL, '### Phase 1');
  const phase2 = section(SKILL, '### Phase 2');
  const phase4 = section(SKILL, '### Phase 4');

  it('the map opens with the EXECUTION line; lanes are disjoint file groups, no fixed count', () => {
    expect(phase1).toMatch(/The map opens with `EXECUTION: lead` \(the default: ONE\s+implementer builds the waves in order\)/);
    expect(phase1).toMatch(/`EXECUTION: fan-out: <why>`/);
    expect(phase1).toMatch(/\*\*Lanes are the truly disjoint file groups\*\* of a wave, with no fixed count/);
    expect(PLANNER).toMatch(/\*\*You decide how the work runs, so the map opens with one line:\*\*/);
    expect(PLANNER).toMatch(/`EXECUTION: lead` \(the default\)/);
    expect(PLANNER).not.toMatch(/sonnet for Medium/);
  });

  it('Phase 4 follows the line: ONE implementer resumed wave by wave, or one fork per lane', () => {
    expect(phase4).toMatch(/The map's `EXECUTION:` line decides how the waves are built; you never re-decide it/);
    expect(phase4).toMatch(/\*\*`EXECUTION: lead`\*\* \(and every S tier\): fork ONE implementer from the \*\*planner\*\*/);
    expect(phase4).toMatch(/`--resume` the same session with the\s+next wave/);
    expect(phase4).toMatch(/\*\*`EXECUTION: fan-out`\*\*: fork one implementer per lane of the wave from the planner, every\s+lane at once/);
    expect(phase4).toMatch(/\*\*Write the tests, run none of them\*\*/);
  });

  // 2026-11-08 (owner, planlama-dongusu): the plan loop converges on classes, computed by the
  // ledger. "No fixed round cap" and "repeat a finding in the same words" are retired: repeats
  // are tracked by id and class, 8 rounds per plan never reset, a recurring class stops the plan
  // with an owner card, and the pragmatist returns for round 1 and after an owner addition.
  it('Phase 2 runs through the ledger: packet, record, status; classes, 8 per plan never reset, the stop card', () => {
    expect(phase2).toMatch(/converges on \*\*classes, not rounds\*\*/);
    for (const verb of ['plan open', 'plan packet', 'plan record', 'plan status', 'plan decide']) expect(phase2, verb).toContain(verb);
    expect(phase2).toMatch(/the FULL current list of\s+blocking findings \(`id`, `class`, `kind`\)/);
    expect(phase2).toMatch(/`settle` \(\*\*3 rounds per plan, never reset\*\*/);
    expect(phase2).toMatch(/dreamcontext plan settle <plan>` ends the\s+loop\. No fourth round and no owner card/);
    expect(phase2).not.toMatch(/8 rounds per plan/);
    expect(phase2).toMatch(/`redesign <class>` \(a class in its 2nd counted round\)/);
    expect(phase2).toMatch(/`stop class` \(3rd counted round\)/);
    expect(phase2).toMatch(/\*\*Daralt\*\*[\s\S]*\*\*Böl\*\*[\s\S]*\*\*Devam\*\*/);
    expect(phase2).toMatch(/a Major only when the fix\s+changes a contract, a gate, a criterion, the wave map or the approach/);
    expect(phase2).toMatch(/a Minor never costs a round/);
    expect(phase2).toMatch(/- \*\*critic\*\*/);
    expect(phase2).toMatch(/- \*\*edge-cases\*\* — otherwise/);
    expect(phase2).toMatch(/- \*\*pragmatist\*\* — risk plans only; joins round 1 and the round after an owner addition only/);
    expect(phase2).toMatch(/\*\*A plan with no risk in it gets ONE critic \(effort medium\)\s+and ONE round\*\*/);
    expect(phase2).toMatch(/pass that number\s+to `goal-live --round N`/);
    expect(phase2).not.toMatch(/No fixed round cap/);
    expect(phase2).not.toMatch(/same findings repeat/);
    const convergence = section(SKILL, '## Convergence rules');
    expect(convergence).toMatch(/The plan loop \(Phase 2\) converges on classes, computed by the ledger/);
    expect(convergence).toMatch(/settle \(the ceiling of \*\*1\s+round for a plan with no risk, 3 rounds for a risk plan, never reset\*\*/);
    expect(SKILL).toMatch(/\*\*Split only where it pays\*\*/);
    expect(SKILL).not.toMatch(/Big work starts already split into child jobs/);
    expect(convergence).toMatch(/a Minor never costs a round/);
    expect(section(SKILL, '### Phase 3')).toMatch(/dreamcontext plan link <plan>/);
    expect(section(SKILL, '### Phase 3')).not.toMatch(/technical_details "<file-by-file plan/);
  });

  it('the plan reviewer carries the severity ladder, the full-list format and the class rule; no same-words rule remains', () => {
    expect(PLAN_REVIEWER).toMatch(/## Severity: only Critical and Major block/);
    for (const level of ['**Critical**', '**Major**', '**Minor**', '**Nit**']) expect(PLAN_REVIEWER).toContain(level);
    expect(PLAN_REVIEWER).toMatch(/`NEEDS_WORK` needs at least one\s+Critical or Major\. With none, the verdict is `SOLID`/);
    expect(PLAN_REVIEWER).toMatch(/an\s+`EXECUTION:` line that does not fit the work/);
    expect(PLAN_REVIEWER).toMatch(/Never upgrade an old Minor to\s+keep the loop going/);
    expect(PLAN_REVIEWER).toMatch(/\*\*Major\*\*: only when the fix changes a contract, a gate, a criterion, the wave map or the\s+approach/);
    expect(PLAN_REVIEWER).toMatch(/the repeat is tracked by id and class, never by wording/);
    expect(PLAN_REVIEWER).toMatch(/Rounds are counted per plan \(1 for a plan with no risk, 3 for a risk plan, never reset/);
    expect(PLAN_REVIEWER).toMatch(/a split the\s+dependencies do not force/);
    expect(PLAN_REVIEWER).toMatch(/ONE packet \(`dreamcontext plan packet`/);
    expect(PLAN_REVIEWER).not.toMatch(/in the same words/);
    expect(PLAN_REVIEWER).not.toMatch(/your own previous findings word for word/);
    expect(section(SKILL, '### Phase 2')).toMatch(/the\s+previous round's raw reviews of ALL lenses verbatim/);
    expect(modeBriefing('plan', { worktreeAllowed: false })).toMatch(/each fed only its packet/);
    expect(PLAN_REVIEWER).toMatch(/\*\*edge-cases\*\* — Empty\/null inputs/);
  });

  it('the planner writes at contract level and revises by class, in its brief and its agent file alike', () => {
    expect(PLANNER_BRIEF).toContain(PLAN_SHAPE_RULES);
    expect(PLANNER).toContain(`<!-- Verbatim copy of PLAN_SHAPE_RULES (src/lib/planner-brief.ts); a drift test holds them equal. -->\n${PLAN_SHAPE_RULES}`);
    expect(PLAN_SHAPE_RULES).toMatch(/\*\*Premise first\.\*\*/);
    expect(PLAN_SHAPE_RULES).toMatch(/`## Environment` \(repo, base branch \+ SHA/);
    expect(PLAN_SHAPE_RULES).toMatch(/go to Build notes: non-blocking/);
    expect(PLAN_SHAPE_RULES).toMatch(/\*\*Revise by class, not by finding\.\*\*/);
    expect(PLAN_SHAPE_RULES).toMatch(/\*\*Rewrite the plan whole\*\* each round/);
    expect(PLANNER).toMatch(/`dreamcontext plan\s+status <plan>`/);
  });

  it('describes Develop as it runs now: the lead builds, one end review, validator on request', () => {
    expect(SKILL).not.toMatch(/a clean reviewer after EVERY wave/);
    expect(SKILL).toMatch(/chat's lead builds each wave itself/);
    expect(SKILL).toMatch(/ONE\s+clean reviewer judges the whole change at the end/);
    expect(SKILL).toContain('dreamcontext goal-live recipe develop|fan-out|builder-brief');
  });
});

/**
 * 2026-10-13: a goal-skill run turned a mobile app into a web app; every judge passed it and
 * the owner opened it to console errors and a PWA that was not responsive. No criterion asked
 * for either: the goal sentence did not say it, the critic checked the stated criteria for
 * testability rather than looking for what was missing, and the planner, a `claude -p`
 * session, had never loaded the goal-planner agent file at all, since the orchestrator retyped
 * its brief. The rule now lives once (USER_FACING_PLAN_RULES) and reaches the planner through a
 * printed brief, the same way the builder rules reach builders.
 */
describe('the plan writes down what the owner will see', () => {
  it('the planner brief is a goal-live recipe and carries the rule', () => {
    expect(GOAL_LIVE_RECIPES['planner-brief']).toBe(PLANNER_BRIEF);
    expect(PLANNER_BRIEF).toContain(USER_FACING_PLAN_RULES);
    expect(PLANNER_BRIEF).toMatch(/never loads the\s+goal-planner agent file: this brief is all it sees/);
  });

  it('the rule: the first 30 seconds, the goal type expectations, an observed last criterion, design for UI', () => {
    expect(USER_FACING_PLAN_RULES).toMatch(/what will the owner notice in the first 30 seconds of opening the result\?/);
    expect(USER_FACING_PLAN_RULES).toMatch(/responsive at a phone \(390 px\) and a desktop \(1440 px\)/);
    expect(USER_FACING_PLAN_RULES).toMatch(/a PWA installs and launches/);
    expect(USER_FACING_PLAN_RULES).toMatch(/compare what its\s+siblings offer the user with what it offers/);
    expect(USER_FACING_PLAN_RULES).toMatch(/in the summary and the approval card the owner reads\.\s+`Owner told left out:` is written by whoever told them/);
    expect(USER_FACING_PLAN_RULES).toMatch(/ends on an OBSERVED criterion/);
    expect(USER_FACING_PLAN_RULES).toMatch(/Green unit tests on an app that does not open are not\s+evidence/);
    expect(USER_FACING_PLAN_RULES).toMatch(/A goal with UI loads the `design` skill/);
  });

  it('the goal-planner agent file holds the same rule word for word (it cannot import it)', () => {
    expect(PLANNER).toContain(USER_FACING_PLAN_RULES);
  });

  it('goal-skill spawns the planner from the printed brief, never a retyped one', () => {
    const spawns = claudeCommands(SKILL).filter((l) => /--session-id <plannerId>/.test(l));
    expect(spawns.length).toBeGreaterThanOrEqual(2);
    for (const l of spawns) expect(l).toContain('"$(cat "$RUN/planner-brief.md")"');
    expect(SKILL).not.toContain('<goal + context>');
    expect(section(SKILL, '### Phase 1')).toMatch(/dreamcontext goal-live\s+recipe planner-brief/);
  });

  it('the critic looks for what is missing; the pragmatist never cuts it as YAGNI', () => {
    expect(PLAN_REVIEWER).toMatch(/\*\*what will the owner notice in the first 30 seconds of\s+opening the result, and which criterion covers it\?\*\*/);
    expect(PLAN_REVIEWER).toMatch(/Judge what is MISSING, not only\s+whether the stated criteria are testable/);
    expect(PLAN_REVIEWER).toMatch(/is an essential, never YAGNI: do not cut it/);
    const major = PLAN_REVIEWER.slice(PLAN_REVIEWER.indexOf('- **Major**'), PLAN_REVIEWER.indexOf('- **Minor**'));
    expect(major).toMatch(/something the owner will notice on first opening the result that no\s+criterion covers/);
    expect(major).toMatch(/a goal the\s+owner opens with no observed criterion/);
    expect(section(SKILL, '### Phase 2')).toMatch(/does a goal the\s+owner opens end on an observed one\?/);
  });

  it('goal-skill opens the result once, at the final gate, and Phase 6 cites it whatever the method', () => {
    const heavy = section(SKILL, '### Phase 4').slice(section(SKILL, '### Phase 4').indexOf('**Heavy steps run once'));
    expect(heavy).toMatch(/the \*\*observed check\*\* whenever a\s+criterion is about what the owner sees/);
    expect(heavy).toMatch(/phone \(390 px\) and a desktop \(1440 px\) width/);
    expect(heavy).toMatch(/a screenshot of each that you READ/);
    const phase6 = section(SKILL, '### Phase 6');
    expect(phase6).toMatch(/Whatever the method, an OBSERVED criterion/);
    expect(phase6).toMatch(/ticked from the final gate's observed check/);
    expect(phase6).toMatch(/you never open the app a second time on the same tree/);
    expect(phase6).toMatch(/adds its screenshots to that evidence, never replaces it/);
    expect(phase6).toMatch(/Green tests never tick it/);
    expect(section(SKILL, '## Hard rules')).toMatch(/\*\*No tick without evidence\.\*\*/);
  });
});

/**
 * 2026-10-14 (owner): goal-skill's Phase 5 is picked by the diff, the same rule as Develop:
 * the router classifies, `builder review-pick` decides one reviewer or the multi-review team
 * (a Full tier, a hot path, or UI plus another area), and the same convergence loop follows.
 */
describe('Phase 5: the review the diff picks', () => {
  const phase5 = section(SKILL, '### Phase 5');

  it('runs the router, then review-pick, and never overrides it', () => {
    expect(phase5).toMatch(/\*\*The diff picks the review, not you\.\*\*/);
    expect(phase5).toContain('dreamcontext builder review-pick "$RUN/route.md"');
    expect(phase5).toMatch(/never override it/);
    expect(phase5.indexOf('review-router')).toBeLessThan(phase5.indexOf('**Convergence by signal:**'));
  });

  it('one reviewer for a small or one-area diff, the team for Full, hot path or UI plus another area', () => {
    expect(phase5).toMatch(/\*\*`reviewer`\*\* \(a small or one-area diff\)/);
    expect(phase5).toMatch(/\*\*`multi-review`\*\* \(a Full tier, a hot path, UI plus another area, or areas it cannot read\)/);
    expect(phase5).toMatch(/exactly the team the line names \(`review-edge-cases` always/);
    expect(phase5).toMatch(/exit 2\s+again = the team without a plan/);
    expect(phase5).toMatch(/never drop or downgrade a\s+Critical or Major/);
  });

  it('the same loop for both, and a team re-check without a new router', () => {
    expect(phase5).toMatch(/The loop below is the same for both/);
    expect(phase5).toMatch(/the router does not run again/);
    expect(phase5).toMatch(/\(mechanics rule 3b\)/);
    expect(section(SKILL, '## Hard rules')).toMatch(/\*\*The diff picks the Phase 5 review\*\*/);
  });

  it('the router names the areas review-pick reads, from a fixed vocabulary', () => {
    expect(ROUTER).toMatch(/### 4b\. Name every area the diff touches/);
    for (const area of ['`frontend`', '`backend`', '`cloud-functions`', '`data`', '`infra`']) expect(ROUTER).toContain(`| ${area} |`);
    expect(ROUTER).toMatch(/Tests and docs are not areas/);
    expect(ROUTER).toContain('"domains": ["frontend", "backend"]');
  });

  it('every agent its Phase 5 may dispatch ships as a core agent', () => {
    for (const a of ['reviewer', 'review-router', 'review-security', 'review-cloud-functions', 'review-frontend', 'review-edge-cases']) {
      expect(existsSync(join(ROOT, 'agents', `${a}.md`)), a).toBe(true);
    }
  });

  it('the multi-review skill says how a run uses it', () => {
    const inRun = section(MULTI_REVIEW, '## Inside a Develop or goal-skill run');
    expect(inRun).toMatch(/dreamcontext builder review-pick <file>/);
    expect(inRun).toMatch(/never drops or downgrades a Critical or\s+Major/);
    expect(inRun).toMatch(/the router\s+does not run again/);
  });
});
