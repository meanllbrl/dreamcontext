/**
 * The Develop run recipe (src/lib/develop-recipe.ts), printed by
 * `dreamcontext goal-live recipe develop`. The Develop briefing carries only the contract and
 * sends the lead here, so these lines ARE the procedure. Each assertion pins a rule a plan
 * review or a measurement paid for (task develop-mode-runs-like-goal-skill-…, R4-R11; v2:
 * task every-piece-of-work-gets-the-lightest-process-…, harness-plan-v2.md); a wording change
 * that keeps the rule passes, a change that drops it fails.
 *
 * What v1 pinned in recipe TEXT (the env strip, the spawn flags, the registry line shape,
 * liveness by kill -0 + ps) is now CODE in `dreamcontext builder` and is pinned by
 * tests/unit/builder-spawn.test.ts; here only the calls and when to make them remain.
 *
 * 2026-10-11 (owner decision on measurement-report-r3.md): `develop` is the lead-builds recipe
 * (D, first block below); the v2 builder fan-out moved unchanged to `fan-out` (R, every block
 * after it), opt-in for work that cannot fit one lead session.
 */
import { describe, it, expect } from 'vitest';
import { DEVELOP_RECIPE as D, FAN_OUT_RECIPE as R, GOAL_LIVE_RECIPES } from '../../src/lib/develop-recipe.js';

const lines = R.split('\n');
const goalLiveLines = lines.filter((l) => /dreamcontext goal-live\b|(?:^|\s|`)goal-live (?:actor|state|phase|start|clear)\b/.test(l));
const section = (from: string, to: string) => R.slice(R.indexOf(from), R.indexOf(to));

describe('develop: the lead builds, checks each wave, and ONE clean reviewer judges the run', () => {
  const dLines = D.split('\n');
  const dSection = (from: string, to: string) => D.slice(D.indexOf(from), D.indexOf(to));

  it('goal-live recipe knows develop and fan-out, and develop is the lead-builds one', () => {
    expect(GOAL_LIVE_RECIPES.develop).toBe(D);
    expect(GOAL_LIVE_RECIPES['fan-out']).toBe(R);
    expect(D).toMatch(/You are the LEAD and you write the code: build each wave yourself, check it yourself/);
  });

  it('starts no builder: no builder session command outside the opt-in pointer', () => {
    expect(D).not.toMatch(/dreamcontext builder (?:base|fork|spawn|resume|wait)\b/);
    expect(D).not.toMatch(/claude -p/);
    const optIn = dSection('## 5.', '## 6.');
    // 2026-10-11 evening: the PLAN's EXECUTION line (or the owner) sends a run to fan-out,
    // never the lead's own judgment mid-run.
    expect(optIn).toMatch(/the plan's map says `EXECUTION: fan-out`/);
    expect(optIn).toMatch(/or when the owner asks for builders/);
    expect(optIn).toMatch(/`dreamcontext goal-live recipe fan-out`/);
    expect(optIn).toMatch(/You\s+do not switch on your own mid-run/);
    expect(optIn).toMatch(/wrong plan, so STOP and say so/);
  });

  it('a simple job\'s build and browser run never wait in line: exit 77 PROOF DEFERRED ends it on its green tests (owner 2026-12-13)', () => {
    const flat = D.replace(/\s+/g, ' ');
    expect(flat).toContain('its build and browser run never wait in line: no free slot now = exit 77 PROOF DEFERRED');
    expect(flat).toContain('says done and that the screen is seen in the next install, never a retry');
  });
  it('never ends its turn on a running judge, and never stops between waves to ask', () => {
    expect(D.indexOf('ABOVE EVERY OTHER RULE')).toBeLessThan(D.indexOf('## 0.'));
    expect(D).toMatch(/never end your turn while a judge you started is still running/);
    expect(D).toMatch(/never stop between waves to ask whether to go on/);
    for (const l of dLines.filter((x) => x.includes('run_in_background'))) expect(l).toMatch(/Never/);
  });

  it('takes ONE start snapshot per run and diffs it at the end, NUL-separated', () => {
    expect(D).toContain('IDX="$(git rev-parse --absolute-git-dir)/dc-$S.idx"');
    expect(D).toContain('[ -f "$REAL" ] && cp "$REAL" "$IDX"');
    expect(D).toContain('dreamcontext tasks log "$S" "run start tree $START"');
    expect(D).toContain('git -c core.quotePath=false diff-tree -r -z --name-status "$START" "$NOW"');
    expect(D).toMatch(/A path you did not change is another session's work/);
  });

  it('a Plan-mode map is used unchanged; its EXECUTION line picks this recipe or fan-out', () => {
    const map = dSection('## 1.', '## 2.');
    expect(map).toMatch(/The plan decides how the run goes, and a map from Plan mode is used unchanged/);
    expect(map).toMatch(/`EXECUTION: lead` \(or there is none\): this recipe, its lanes built one after another/);
    expect(map).toMatch(/`EXECUTION: fan-out`: section 5/);
    expect(map).toContain('WAVE MAP: EXECUTION: lead | W1');
    expect(map).toMatch(/as FEW waves as the\s+dependencies allow, and one wave is fine/);
    expect(map).toMatch(/never in\s+a test wave/);
  });

  it('each wave: build it, check it ONCE through builder test, fix and re-run only what failed', () => {
    const wave = dSection('## 2.', '## 3.');
    expect(wave).toMatch(/Build the wave yourself, its tests with it/);
    expect(wave).toContain('dreamcontext builder test "$S" --wave N --related <every path you changed> --also <also-run tests>');
    expect(wave).toMatch(/SHOW its\s+output/);
    expect(wave).toContain('dreamcontext builder test "$S" --wave N --failed --related <files the fix changed>');
    expect(wave).toMatch(/`FAILED 2x` after\s+a second fix = STOP and put it to the owner/);
    expect(wave).toMatch(/timeout under load is the machine/);
    expect(wave).toMatch(/Tick that wave's criteria \(only what is demonstrably true\)/);
    expect(wave).toMatch(/a plan that\s+turns out to be wrong = STOP/);
  });

  it('ONE end reviewer on Opus over every changed path by name, the final check after it', () => {
    const end = dSection('## 3.', '## 4.');
    expect(end).toMatch(/The final check, ONCE, after the last PASS/);
    expect(end).toMatch(/ONE `reviewer` sub-agent \(Agent tool, model opus, effort high, not in the background\)/);
    expect(end).toMatch(/every path you changed, enumerated by name, with START and NOW, never a\s+bare `git diff` against a ref/);
    expect(end).toMatch(/never paste a diff/);
    expect(end).toMatch(/Record the verdict BEFORE anything else/);
    expect(end).toMatch(/fix exactly the findings, each across its whole class,\s+or the failure and nothing else/);
    // 2026-11-08 (develop-inceleme-dongusu): the class stop replaces "the SAME finding twice".
    expect(end).not.toMatch(/SAME finding twice/);
    expect(end).toMatch(/A class in its 3rd counted round = STOP: the loop prints the owner's card/);
    expect(end).toMatch(/You never sign off on your own work/);
    expect(end).toMatch(/A run's own\s+proof is the tests of its whole diff, the type checks and the build; the full suite is not\s+a run's check\. It runs once per release cut, after its build/);
  });

  it('closes by the Validation method; the validator only on the owner\'s request, never after an unreviewed fix', () => {
    const end = dSection('## 3.', '## 4.');
    expect(end).toMatch(/A command that passed: `dreamcontext tasks status "\$S" completed/);
    expect(end).toMatch(/A manual or browser check: `dreamcontext tasks status "\$S" in_review/);
    expect(end).toMatch(/It runs ONLY when the owner asks for it/);
    expect(D).toMatch(/VALIDATOR: "[^"]*screenshots and a video/);
    expect(D).toMatch(/never\s+re-validate an unreviewed fix/);
  });

  it('a red final check goes back through review like a reviewer FAIL: nothing closes on an unread fix', () => {
    const end = dSection('## 3.', '## 4.');
    expect(end).toMatch(/A reviewer FAIL or a red final check takes the same path/);
    expect(end).toMatch(/Only what the fix touched runs: no build, no browser/);
    expect(end).toMatch(/effort\s+medium/);
    expect(end).toMatch(/Rounds have no cap/);
    expect(end).toMatch(/Nothing closes on a fix no reviewer has read/);
  });

  it('a reopened run that used builders is handed to the fan-out recipe, never rebuilt by the lead', () => {
    const reopen = D.slice(D.indexOf('## 6.'));
    expect(reopen).toMatch(/A run that used builders is NOT reopened by this recipe/);
    expect(reopen).toContain('dreamcontext builder status "$S"');
    expect(reopen).toMatch(/`wN start tree` lines/);
    expect(reopen).toMatch(/section 6 of `dreamcontext goal-live recipe fan-out`/);
    expect(reopen.indexOf('NOT reopened')).toBeLessThan(reopen.indexOf('The last `run start tree` line'));
  });

  it('a lead run spends no turn on goal-live status: the chat map reads the transcript', () => {
    expect(dLines.filter((l) => /goal-live (?:start|phase|actor|state|clear)/.test(l))).toEqual([]);
  });

  it('builders go through the fan-out recipe from its section 0, and a reopen adopts the run', () => {
    expect(D).toMatch(/follow it from its section 0/);
    const reopen = R.slice(R.indexOf('## 6.'));
    expect(reopen).toContain('dreamcontext goal-live start --goal "$S" --mode develop || true');
  });
});

describe('builders are started by the CLI, never by a hand-written claude -p', () => {
  it('no line launches claude itself', () => {
    expect(R).not.toMatch(/nohup claude -p/);
    expect(R).not.toMatch(/claude -p "/);
    expect(R).not.toMatch(/--session-id "\$SID"/);
    expect(R).toMatch(/never by a `claude -p` line you\s+write/);
  });

  it('a run with 2+ lanes mints ONE base and forks from it; a single lane is spawned fresh', () => {
    expect(R).toContain('dreamcontext builder base "$S" --prompt-file "$ROOT/tmp/develop/$S/base.md"');
    expect(R).toMatch(/A run with 2\+ lanes in total forks every builder from ONE base session/);
    expect(R).toMatch(/A run that is a single lane has no base: it uses `builder spawn`/);
    expect(R).toMatch(/Over 150k tokens .*\n?.*--remint/);
  });

  it('every fork of a wave starts at once; a cache miss switches the next waves to fresh builders', () => {
    const forks = lines.filter((l) => /^\s+dreamcontext builder fork "\$S" wN-[A-Z] --owns /.test(l));
    expect(forks).toHaveLength(2);
    // a blocking canary held the other lanes for the fork's whole first turn (3 min measured)
    for (const f of forks) expect(f).not.toContain('--canary');
    for (const f of forks) expect(f).toMatch(/--prompt-file "\$ROOT\/tmp\/develop\/\$S\/wN-[A-Z]\.md"/);
    expect(R).toMatch(/Fork every lane of the wave at once/);
    expect(R).toMatch(/never wait for one fork before starting the next/);
    expect(R).toMatch(/CACHE MISS = start the next waves' lanes\s+with `dreamcontext builder spawn`/);
  });

  it('never starts anything with run_in_background', () => {
    const mentions = lines.filter((l) => l.includes('run_in_background'));
    expect(mentions.length).toBeGreaterThan(0);
    for (const l of mentions) expect(l).toMatch(/Never|never|no run_in_background/);
  });

  it('builders are told never to call goal-live, and how to end', () => {
    expect(R).toMatch(/Builders never call goal-live/);
    expect(R).toMatch(/BUILDER:[\s\S]*Never call dreamcontext goal-live/);
    expect(R).toMatch(/files changed:/);
  });

  it('every builder call gets the Bash tool\'s 10-minute timeout (base, wait and test block)', () => {
    expect(R).toMatch(/Give every `dreamcontext builder` call the Bash tool's\s+`timeout: 600000`/);
  });
});

describe('the lead blocks on its children instead of ending its turn', () => {
  it('states the rule above every other one', () => {
    expect(R.indexOf('never end your turn while a builder or judge you started is still')).toBeGreaterThan(-1);
    expect(R.indexOf('ABOVE EVERY OTHER RULE')).toBeLessThan(R.indexOf('## 0.'));
    expect(R).toMatch(/the owner is not your scheduler/);
  });

  it('works in parallel, then ONE blocking wait with its three exits', () => {
    const wait = section('### 2d.', '### 2e.');
    expect(wait).toMatch(/While the lanes run, do what does not need their output/);
    expect(wait).toContain('dreamcontext builder wait "$S"');
    expect(wait).toMatch(/Exit 0 = every lane returned/);
    expect(wait).toMatch(/4 = the 9-minute slice ended with lanes still running: run it\s+again/);
    expect(wait).toMatch(/5 = one needs you/);
    expect(wait).toMatch(/`paused` \(usage limit\) = resume the\s+same lane later/);
  });
});

describe('the per-wave snapshot and scope (R4)', () => {
  it('seeds a task-keyed index in the git dir from the real index, then writes a tree', () => {
    expect(R).toContain('IDX="$(git rev-parse --absolute-git-dir)/dc-$S-wN.idx"');
    expect(R).toContain('REAL="$(git rev-parse --git-path index)"');
    expect(R).toContain('[ -f "$REAL" ] && cp "$REAL" "$IDX"');
    expect(R).toContain('GIT_INDEX_FILE="$IDX" git add -A && GIT_INDEX_FILE="$IDX" git write-tree');
  });

  it('logs the start tree for a reopened lead, and diffs trees NUL-separated with quotePath off', () => {
    // START, not BASE: "base" is the builder base session now.
    expect(R).toContain('dreamcontext tasks log "$S" "wN start tree $START"');
    expect(R).toContain('git -c core.quotePath=false diff-tree -r -z --name-status "$START" "$NOW"');
    expect(R).not.toMatch(/\$BASE\b/);
  });

  it('classifies collisions and unclaimed paths; the end reviewer gets the union by name', () => {
    expect(R).toMatch(/COLLISION/);
    expect(R).toMatch(/unclaimed/);
    expect(R).toMatch(/tell the owner once/);
    expect(R).toMatch(/union of every wave's scope\s+no wave reviewer read, enumerated by name, with the wave-1 START tree/);
    expect(R).toMatch(/never a bare\s+`git diff`/);
    expect(R).toMatch(/status A are new: read them whole/);
    expect(R).toMatch(/fetches its own changes; never paste a diff/);
  });

  it('the earlier wave\'s builders must be gone before a snapshot is taken', () => {
    expect(R).toMatch(/no builder of an earlier wave is running \(`dreamcontext builder status "\$S"`\)/);
  });
});

describe('ONE check per wave, failures routed to the owning lane', () => {
  const check = section('### 2e.', '### 2f.');

  it('the lead checks the whole wave once, with the also-run list', () => {
    expect(check).toContain('dreamcontext builder test "$S" --wave N --related <every changed path> --also <also-run tests>');
    expect(check).toMatch(/SHOW its output/);
    expect(check).toMatch(/"NOT GREEN: no test covers"\s+line/);
    expect(check).toMatch(/75 = a check did not run, its place in line is kept/);
  });

  it('a failure resumes the owning lane with exactly its output, then re-runs only what failed', () => {
    expect(check).toContain('dreamcontext builder resume "$S" wN-L --message-file "$ROOT/tmp/develop/$S/wN-L-fix.md"');
    expect(check).toMatch(/write exactly its FAIL lines/);
    expect(check).toContain('dreamcontext builder test "$S" --wave N --failed --related <files the fix changed>');
    expect(check).toMatch(/the producer of a contract before its consumer/);
  });

  it('a lane that does not converge goes to the owner', () => {
    expect(check).toMatch(/`FAILED 2x`, or the CLI refusing a 4th resume = STOP and put it to the owner/);
  });

  it('a red under load is the machine, re-run before anyone is resumed', () => {
    expect(check).toMatch(/timeout under load is the machine/);
  });

  it('an "outside my files" report goes to the lane that owns that file', () => {
    expect(check).toMatch(/"outside my files" item in a report goes to the lane that owns that file, by resume/);
  });
});

describe('review where it pays (owner decision 15, 2026-10-11)', () => {
  it('the map marks contract and hot-path waves REVIEWED; every other wave waits for the end review', () => {
    const map = section('## 1.', '## 2.');
    expect(map).toMatch(/Mark a wave REVIEWED when it is a contract wave/);
    expect(map).toMatch(/money, auth, secrets, migrations, outbound messages/);
    expect(map).toMatch(/Every other wave is reviewed once, at the end of the run/);
  });

  it('states that it reverses the 2026-09-26 per-wave review', () => {
    expect(R).toMatch(/REVERSES the owner's 2026-09-26 call that a reviewer closes\s+every wave/);
  });

  it('a REVIEWED wave\'s reviewer runs in the same message as its tests', () => {
    expect(R).toMatch(/A REVIEWED wave\s+dispatches its reviewer \(2f\) in the SAME message as this call/);
    expect(section('### 2f.', '### 2g.')).toMatch(/not in the background/);
  });

  it('the final check waits for the end review, which is skipped when every wave was reviewed', () => {
    const end = section('## 3.', '## 4.');
    expect(end).toMatch(/The final check, ONCE, after the last PASS/);
    expect(end).toMatch(/A run whose every wave was REVIEWED skips it/);
    expect(end).toMatch(/a fresh reviewer \(model opus, effort\s+medium, not in the background\) re-checks only the previous findings and the fix/);
  });
});

describe('the base learns each wave before the next forks', () => {
  it('updates by resume after a green wave, write-ahead, never after the last', () => {
    const close = section('### 2g.', '## 3.');
    expect(close).toMatch(/Only when its check is GREEN and its reviewer \(if any\) passed/);
    expect(close).toContain('dreamcontext builder base "$S" --update "$ROOT/tmp/develop/$S/base-delta-wN.md" --wave N');
    expect(close).toMatch(/The delta is in the task log before the base reads it/);
    expect(close).toMatch(/No update after the last wave/);
  });
});

describe('goal-live call discipline (R11, R1, R10)', () => {
  it('every goal-live command ends in || true and nothing is chained after it with &&', () => {
    const commands = lines.filter((l) => /^\s+dreamcontext goal-live /.test(l));
    expect(commands.length).toBeGreaterThanOrEqual(8);
    for (const l of commands) {
      expect(l, l).toMatch(/\|\| true\s*$/);
      expect(l.slice(l.indexOf('goal-live')), l).not.toContain('&&');
    }
    for (const l of goalLiveLines) expect(l.slice(l.indexOf('goal-live')), l).not.toContain('&&');
  });

  it('every wave-qualified actor names both --role and --wave', () => {
    const actors = goalLiveLines.filter((l) => /goal-live actor w[NM0-9]+-/.test(l));
    expect(actors.length).toBeGreaterThanOrEqual(2);
    for (const l of actors) {
      expect(l, l).toMatch(/--role (?:implementer|reviewer)/);
      expect(l, l).toMatch(/--wave [NM0-9]/);
    }
  });

  it('never enters impl or codereview after validate', () => {
    const at = R.indexOf('goal-live phase validate');
    expect(at).toBeGreaterThan(0);
    expect(R.slice(at)).not.toMatch(/goal-live phase (?:impl|codereview)/);
    expect(R).toMatch(/the phase STAYS validate/);
    expect(R).toContain('final-fix-reviewer');
  });

  it('a review FAIL re-enters impl and codereview for that wave, so the retry is a round on the map', () => {
    const fail = R.slice(R.indexOf('FAIL: re-enter the build'));
    expect(fail).toBeTruthy();
    const impl = fail.indexOf('dreamcontext goal-live phase impl --wave N || true');
    const review = fail.indexOf('dreamcontext goal-live phase codereview --wave N || true');
    const reviewer = fail.indexOf('goal-live actor wN-reviewer --kind fresh --role reviewer --wave N --round 2');
    expect(impl).toBeGreaterThan(0);
    expect(review).toBeGreaterThan(impl);
    expect(reviewer).toBeGreaterThan(review);
  });

  it('says each Bash call is a fresh shell, and how values cross calls', () => {
    expect(R).toMatch(/EACH BASH CALL IS A FRESH SHELL/);
    expect(R).toMatch(/pasting the literal value printed earlier|reading it back from the task log/);
  });

  it('a verdict is recorded before the next phase', () => {
    expect(R).toMatch(/Record the verdict BEFORE the next phase/);
    expect(R).toContain('dreamcontext goal-live state wN-reviewer=PASS --wave N || true');
  });
});

describe('closing by the Validation method (owner decisions 8 and 13)', () => {
  const end = section('## 3.', '## 4.');

  it('a command method runs once in the final check and closes the task with its result', () => {
    expect(end).toMatch(/the task's Validation\s+method when it is a command/);
    expect(end).toMatch(/A command that passed: .*phase done/);
    expect(end).toMatch(/completed "<what shipped \+ the command and its result>"/);
  });

  it('a manual or browser method goes to in_review and only OFFERS the validator', () => {
    expect(end).toMatch(/A manual or browser check: `dreamcontext tasks status "\$S" in_review/);
    expect(end).toMatch(/It runs ONLY when the owner asks for it/);
    expect(end.indexOf('When the owner asks:')).toBeLessThan(end.indexOf('goal-live phase validate'));
  });

  it('the validator proves the result with screenshots and a video', () => {
    expect(R).toMatch(/VALIDATOR: "[^"]*screenshots and a video/);
    expect(R).toMatch(/Flaky or skipped is FAIL/);
  });

  it('every validator verdict is also a task-log line', () => {
    expect(R).toContain('"validator PASS"');
    expect(R).toContain('"validator FAIL -> wM-L"');
  });

  it('the full suite is not in the loop: only when the Validation method names it', () => {
    expect(end).toMatch(/A run's own\s+proof is the tests of its whole diff, the type checks and the build; the full suite is not\s+a run's check\. It runs once per release cut, after its build/);
  });
});

describe('reopen and the wave map (R8, R10)', () => {
  it('start --mode develop adopts; a wave-map mismatch starts fresh', () => {
    expect(R).toContain('dreamcontext goal-live start --goal "$S" --mode develop || true');
    expect(R).toMatch(/ADOPTS/);
    expect(R).toMatch(/impl\.waves differs from\s+the task's wave map, start fresh/);
  });

  it('a reopen reads the sessions from the CLI and the open failures from the wave\'s state file', () => {
    const reopen = R.slice(R.indexOf('## 6.'));
    expect(reopen).toContain('dreamcontext builder status "$S"');
    expect(reopen).toMatch(/last `wN start tree` line/);
    expect(reopen).toMatch(/`test-wN\.json`[\s\S]*--failed/);
  });

  it('the mid-fix reopen rule: never re-validate an unreviewed fix', () => {
    expect(R).toMatch(/validator FAIL newer than any\s+final-fix-reviewer PASS/);
    expect(R).toMatch(/never re-validate an unreviewed fix/);
  });

  it('the wave map: lanes are the disjoint file groups (no fixed count), a Plan-mode map used unchanged', () => {
    expect(R).toMatch(/lanes are its truly disjoint file groups, with no\s+fixed count/);
    expect(R).not.toMatch(/at most 3 lanes/);
    expect(R).toMatch(/DISJOINT files/);
    expect(R).toMatch(/used unchanged/);
    expect(R).toMatch(/sent you here: the plan's map says `EXECUTION: fan-out`, or the owner asked for builders/);
  });

  it('a quiet machine starts every lane of a wave at once, a busy one 2 at a time', () => {
    const start = section('### 2c.', '### 2d.');
    expect(start).toMatch(/`quiet` = start every lane of the wave at once/);
    expect(start).toMatch(/`busy` \(1-min load above the core count\) = 2 lanes at a time this wave/);
  });

  it('the wave map has as few waves as the dependencies allow', () => {
    expect(R).toMatch(/as FEW\s+waves as the dependencies allow/);
    expect(R).toMatch(/Wave count = the longest dependency chain/);
    expect(R).toMatch(/A criterion goes in the EARLIEST wave whose\s+inputs exist/);
    expect(R).toMatch(/A file clash is never a reason for a new wave/);
    expect(R).toMatch(/never a test wave/);
    expect(R).toMatch(/never a closing wave of their own/);
    expect(R).toMatch(/A topic split \(server, then client, then docs\) is not a dependency/);
  });
});

/**
 * 2026-10-13: a mobile-to-web run closed green with a reviewer PASS, and the owner opened an
 * app full of errors that was not responsive. A criterion about what the owner sees had been
 * ticked from unit tests. Both recipes now tick nothing without evidence, open the result at
 * the end, and their reviewers fail a tick that only inferred what the owner sees.
 */
describe('no tick without evidence, in both recipes', () => {
  for (const [name, recipe] of [['develop', D], ['fan-out', R]] as const) {
    const at = (from: string, to: string) => recipe.slice(recipe.indexOf(from), recipe.indexOf(to));

    it(`${name}: a tick carries its evidence, and a run with an unticked criterion does not close`, () => {
      const waves = at('## 2.', '## 3.');
      expect(waves).toMatch(/A tick needs its evidence in the same log line/);
      expect(waves).toMatch(/No evidence = no tick, and a run with an unticked criterion\s+does not close/);
    });

    it(`${name}: the final check opens the result at a phone and a desktop width and reads the screenshots`, () => {
      const end = at('## 3.', '## 4.');
      expect(end).toMatch(/The observed check/);
      expect(end).toMatch(/phone \(390 px\) and a desktop \(1440 px\) width/);
      expect(end).toMatch(/READ the screenshots\s+yourself/);
      expect(end).toMatch(/tick those criteria here, with that\s+evidence, never earlier/);
      // It sits with the final check, before the verdict is recorded and the run closes.
      expect(end.indexOf('The observed check')).toBeLessThan(end.indexOf('Close by the task'));
    });

    if (name === 'fan-out') {
      it('fan-out: an all-REVIEWED run still gets the end reviewer when the owner sees the result', () => {
        const end = at('## 3.', '## 4.');
        expect(end).toMatch(/A run whose every wave was REVIEWED skips it, unless a criterion\s+is about what the owner sees: then this reviewer still runs/);
      });
    }

    it(`${name}: the reviewer says whether each tick observed or inferred`, () => {
      const brief = recipe.slice(recipe.indexOf('REVIEWER: "'), recipe.indexOf('VALIDATOR: "'));
      expect(brief).toMatch(/OBSERVED it or inferred it/);
      expect(brief).toMatch(/ticked with no screenshot, is FAIL/);
    });
  }
});

/**
 * 2026-10-14 (owner): the end review is picked by the diff. The review-router classifies,
 * `builder review-pick` decides one reviewer or the multi-review team, and the same
 * FAIL -> fix -> fresh re-review loop runs either way. The lead merges a team's reports but,
 * being the author, never drops or downgrades a blocking finding.
 */
/**
 * 2026-10-24 (owner, model-efor report): a judge with no effort named inherited the lead's, so a
 * medium lead had medium reviewers. Every judge dispatch names its own: Opus high, the router
 * Opus low (2026-12-19: sub-agents run on Opus), and the agent definitions pin the same (agents/ frontmatter).
 */
describe('every judge names its model and effort, in both recipes', () => {
  for (const [name, recipe] of [['develop', D], ['fan-out', R]] as const) {
    it(`${name}: reviewers, the team and the validator run Opus high; the router Opus low`, () => {
      const judges = [...recipe.matchAll(/`(reviewer|goal-validator)` (?:sub-agent )?\(([^)]*)\)/g)];
      expect(judges.length).toBeGreaterThanOrEqual(2);
      for (const [, , opts] of judges) expect(opts).toMatch(/model opus, effort high/);
      expect(recipe).toMatch(/sub-agent each \(model opus, effort high, not in the background\)/);
      expect(recipe).toContain('ONE `review-router` sub-agent (Agent tool, model opus, effort low)');
      expect(recipe).not.toMatch(/model opus(?!, effort)/);
    });
  }

  it('the agent definitions pin the same efforts', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const fm = (agent: string) => readFileSync(join(__dirname, '../../agents', `${agent}.md`), 'utf-8').split('\n---')[0];
    for (const judge of ['reviewer', 'review-security', 'review-edge-cases', 'review-frontend', 'review-cloud-functions', 'goal-plan-reviewer', 'goal-validator']) {
      expect(fm(judge), judge).toMatch(/^model: opus\neffort: high$/m);
    }
    // 2026-12-19 (6abfc6309, sub-agent model rule): the definition runs on Opus and the recipe's
    // dispatch names Opus too, so the two agree. The effort is what differs from the judges.
    expect(fm('review-router')).toMatch(/^model: opus\neffort: low$/m);
  });
});

// 2026-11-08 (develop-inceleme-dongusu): every review round runs through the plan's ledger in code
// mode; the packet, the class-wide fix, the harm rule and the owner's stop card are the CLI's.
describe('the review loop, in both recipes', () => {
  for (const [name, recipe] of [['develop', D], ['fan-out', R]] as const) {
    const flat = recipe.replace(/\s+/g, ' ');
    it(`${name}: open, packet, record and status are the loop's verbs; the packet is the dispatch`, () => {
      expect(recipe).toContain('dreamcontext builder review open "$S" --lenses <reviewer, or the team> --start "$START"');
      expect(recipe).toContain('dreamcontext builder review packet "$S" --lens <reviewer> --tree "$NOW" --paths <every path, by name>');
      expect(flat).toContain('Dispatch each reviewer with only "Read <the packet path> and follow it."');
      expect(flat).toContain('dreamcontext builder review record "$S" --lens <reviewer> --file <it>');
      expect(flat).toMatch(/`open` takes `--criteria-file <the task's criteria and its "Owner told left out" line>`/);
    });
    it(`${name}: a FAIL is fixed by class, the next packet needs the sweep, a Major needs its harm`, () => {
      expect(flat).toContain('A FAIL is fixed by CLASS, never by the finding\'s sentence');
      expect(flat).toContain('read and verify any code a reviewer suggests before you use it');
      expect(flat).toContain('`sweep: <class> | <sibling paths checked> | <the one place fixed>` line per open class: the next packet refuses without it');
      expect(flat).toContain('A Major counts only with a concrete harm written out; one without is recorded as Minor and opens no round');
      expect(flat).toContain('in its 3rd the loop stops and `builder review status` prints the owner\'s stop card');
      expect(flat).toContain('Rounds are never capped.');
      expect(flat).not.toMatch(/SAME finding twice/);
    });
    it(`${name}: a re-review reads the CLI's packet, and a PARTIAL's text goes to the fresh copy`, () => {
      expect(flat).toContain('hands it `git diff <the tree it reviewed> <FIX>` per file, the previous findings word for word, every reviewer\'s raw review and your changes.md');
      expect(flat).toContain('dispatch a fresh copy of that agent on the same packet, which now carries the partial review');
    });
  }
  it('fan-out: a wave reviewer runs its own loop, and the lane gets the class rule', () => {
    const flat = R.replace(/\s+/g, ' ');
    expect(flat).toContain('section 3\'s loop with `--loop wN` on every `builder review` call');
    expect(flat).toContain('resume the owning builder with EXACTLY the findings and the class rule');
    expect(flat).toContain('In a fan-out run the owning lane makes the fix');
  });
});

describe('the end review the diff picks, in both recipes', () => {
  for (const [name, recipe] of [['develop', D], ['fan-out', R]] as const) {
    const end = recipe.slice(recipe.indexOf('## 3.'), recipe.indexOf('## 4.'));

    it(`${name}: the router runs and review-pick decides, before the review is dispatched`, () => {
      expect(end).toMatch(/ONE `review-router` sub-agent/);
      expect(end).toContain('dreamcontext builder review-pick "$ROOT/tmp/develop/$S/route.md"');
      expect(end).toMatch(/Exit 2 = no plan in the reply:\s+run the router once more; exit 2 again = the team without a plan/);
      expect(end).toMatch(/No `review-\*` agents in this project\? Use\s+general-purpose agents/);
      expect(end).toMatch(/you never override it/);
      expect(end.indexOf('builder review-pick')).toBeLessThan(end.indexOf('builder mark review-start'));
    });

    it(`${name}: the team is the router's specialists, each on its own scope`, () => {
      expect(end).toMatch(/For `multi-review`, instead of that one reviewer: exactly the team the line names/);
      expect(end).toMatch(/every changed path when the plan names none for it/);
      expect(end).toMatch(/`review-edge-cases` is always on it and also gets the REVIEWER brief's sentence on ticked\s+criteria/);
    });

    if (name === 'fan-out') {
      it('fan-out: a skipped end review skips the pick too', () => {
        expect(end).toMatch(/a run whose end review is skipped skips the pick too/);
      });
    }

    it(`${name}: the author merges but never lowers a blocking finding`, () => {
      expect(end).toMatch(/never drop or downgrade a Critical or Major, since you are the author/);
      expect(end).toMatch(/Any Critical or Major = FAIL/);
    });

    it(`${name}: a team FAIL is re-checked by the specialists that raised it, no new router`, () => {
      expect(end).toMatch(/one specialist for each that raised a blocking\s+finding \(effort medium\), fed only its previous findings word for word/);
      expect(end).toMatch(/the\s+router does not run again/);
    });
  }
});

describe('waves live inside the task (both recipes, owner 2026-11-09)', () => {
  for (const [name, recipe] of [['develop', D], ['fan-out', R]] as const) {
    it(`${name}: no sub-task per wave; existing wave sub-tasks keep their progress, close and reopen`, () => {
      expect(recipe).toContain('**Waves live inside the task.**');
      expect(recipe).toMatch(/never open a sub-task per wave/);
      expect(recipe).toMatch(/a sub-task is only for a part of big work\s+that is delivered and checked on its own/);
      expect(recipe).not.toContain('tasks create "Wave N');
      expect(recipe).toContain('dreamcontext tasks list --parent "$S" --json');
      expect(recipe).toContain('dreamcontext tasks status <wave-N> in_progress');
      expect(recipe).toContain('dreamcontext tasks complete <wave-N> "<the check\'s summary line>"');
      expect(recipe).toMatch(/A wave never closes\s+without a green check/);
      expect(recipe).toMatch(/move "\$S" to `in_review` instead and name those sub-tasks/);
      expect(recipe).toMatch(/the open child with the smallest `wave`/);
      expect(recipe).toMatch(/`--wave` always comes from that field/);
    });
  }
});

/**
 * 2026-11-12, overnight audit (B10). OR-4: a build and browser pass before the end review was
 * redone after its fixes in 83% of the runs that did one, so the code is reviewed first and the
 * build and the observed check run once, after the code PASS. OR-3/OR-8: a red keeps its log and
 * repeats are counted per code tree, so `--because` leaves the normal path. TK-1: the recipe runs
 * with no task (small work), and a child never files one.
 */
describe('the end of a run: code review first, build and observed check once after its PASS', () => {
  for (const [name, recipe] of [['develop', D], ['fan-out', R]] as const) {
    const end = recipe.slice(recipe.indexOf('## 3.'), recipe.indexOf('## 4.'));
    it(`${name}: the observed check and the final check come after the end reviewer and its verdict`, () => {
      const reviewer = end.indexOf(name === 'develop' ? 'ONE `reviewer` sub-agent' : 'ONE `reviewer` (model opus');
      expect(reviewer).toBeGreaterThan(-1);
      expect(end.indexOf('The observed check, ONCE, after the code PASS')).toBeGreaterThan(reviewer);
      expect(end.indexOf('The final check, ONCE, after the last PASS')).toBeGreaterThan(reviewer);
      expect(end).toMatch(/Nothing of this runs before the code PASS/);
      // Exactly one observed check in the section: no second copy before the review.
      expect(end.split('The observed check').length - 1).toBe(1);
    });
  }

  it('develop: the verdict is recorded before the final check, and a red final check is reviewed with its ticks', () => {
    const end = D.slice(D.indexOf('## 3.'), D.indexOf('## 4.'));
    expect(end.indexOf('Record the verdict BEFORE anything else')).toBeLessThan(end.indexOf('The final check, ONCE'));
    expect(end).toMatch(/the fix's reviewer also\s+reads the ticks and their evidence/);
  });

  it('fan-out: the all-REVIEWED ticks review runs after the final check', () => {
    expect(R).toMatch(/then this reviewer still runs, after the final check, over the\s+task's ticks/);
  });
});

describe('a red check is read, not re-run; repeats are per code tree', () => {
  for (const [name, recipe] of [['develop', D], ['fan-out', R]] as const) {
    it(`${name}: read the kept log, never re-run to see more; changed code needs no --because`, () => {
      expect(recipe).toMatch(/READ that log, never\s+re-run a check to see more of its output/);
      expect(recipe).toMatch(/per code tree: a run on code\s+that changed is new proof and always runs/);
      expect(recipe).toMatch(/`--because "<why>"` is not part of a normal run/);
      expect(recipe).not.toMatch(/per branch, phase and command/);
    });
  }
});

describe('develop runs with no task (small work)', () => {
  it('names the no-task path before set-up: no task, no sub-task, the run name, no tasks lines', () => {
    const top = D.slice(0, D.indexOf('## 0.'));
    expect(top).toMatch(/NO TASK IN YOUR BRIEF = small work/);
    expect(top).toMatch(/create none, and never a sub-task/);
    expect(top).toMatch(/every\s+`dreamcontext tasks \.\.\.` line below is skipped/);
    expect(top).toMatch(/\$ROOT\/tmp\/develop\/\$S\/run\.md and into your last reply/);
    expect(top).toMatch(/--goal "<what the brief asks>"/);
    expect(top).toMatch(/STOP and tell the Super; only the Super or the owner opens the\s+ONE task/);
  });

  it('the close points a task-less run at its last reply', () => {
    expect(D).toMatch(/Close by the task's Validation method \(no task: your last reply/);
  });

  it('the loop it names accepts a task-less open', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(__dirname, '../../src/cli/commands/review-loop.ts'), 'utf-8');
    expect(src).toMatch(/\.option\('--goal <text>'/);
  });
});

/** B10 review (2026-11-12): with the observed check after the code PASS, its ticks get their own clean reader on every path. */
describe('the ticks the observed check made are read by a clean reviewer, green or red', () => {
  for (const [name, recipe] of [['develop', D], ['fan-out', R]] as const) {
    it(`${name}: the ticks review follows the observed check, before the close, with its own brief`, () => {
      const end = recipe.slice(recipe.indexOf('## 3.'), recipe.indexOf('## 4.'));
      const ticks = end.indexOf('The ticks review, whenever the observed check ticked a criterion (its check green or red)');
      expect(ticks).toBeGreaterThan(end.indexOf('The observed check, ONCE'));
      expect(ticks).toBeLessThan(end.indexOf('Close by the task'));
      expect(end).toMatch(/ONE fresh `reviewer` \(model opus, effort high, not in the background\) with the TICKS\s+brief/);
      const briefs = recipe.slice(recipe.indexOf('TICKS: "'), recipe.indexOf('VALIDATOR: "'));
      expect(briefs).toMatch(/Open every screenshot/);
      expect(briefs).toMatch(/a tick with no screenshot, or one\s+that does not show it, or console errors the tick ignores, is FAIL/);
    });
  }
});
