---
name: goal-skill
description: >-
  Drive a non-trivial goal to completion under sub-agent orchestration: plan, review, implement,
  validate. Load on `/goal-skill`, "drive this goal to completion", "subagent-driven development",
  "orchestrate this build".
tags: [goal, orchestration, sdd, sub-agents, planning, review, validation]
alwaysApply: false
---

# Goal-Skill v2 — subagent-driven goal completion, fork the builders, keep the judges clean

You are the **orchestrator**. Like `multi-review` and `council`, **you do not write
production code yourself** — you dispatch sub-agents, read their results, gate the
transitions between phases, and drive convergence loops until the goal is genuinely
reached. Your value is judgment at the gates, not typing in the editor.

You are also the **single writer** of the task doc and its dependency map. Sub-agents
report back to you; they never write the map or the session registry themselves.

A "goal" is reached when **validation passes against criteria the user agreed to** —
not when the code looks done, not when tests you invented pass, not when you're tired
of iterating.

## When to invoke

- `/goal-skill` (primary entry)
- "drive this goal to completion" / "build this properly" / "orchestrate this"
- "subagent-driven development" / "SDD"
- A non-trivial feature or fix the user wants executed with planning + review + validation rigor.

**Do NOT use it for**: trivial one-file edits, quick questions, or work where a single
implementer pass is obviously enough. Orchestration spends real tokens. Match the
machinery to the size of the goal — the tier router below exists precisely so a small
goal doesn't pay large-goal ceremony. If the goal is small, say so and just do it.

## The two-lane model (read this before dispatching anything)

v2's core idea: **one base session accumulates all goal context. Builders fork from it
once and are resumed on every loop round — only the delta is new tokens. Judges stay
clean and fresh every round, meeting the work only through the task doc.**

| Lane | Who | Context | Rule |
|---|---|---|---|
| **Builders** | `goal-planner`, `goal-implementer` ×N | CLI sessions, forked once, resumed per round | Fork inherits full context at cache-read price (~10%); resume pays only the delta |
| **Judges** | `goal-plan-reviewer` ×N, `reviewer`, `goal-validator` | Claude Code Agent-tool subagents | Always clean and fresh; fed only the task doc / diff — **never forked, never resumed** |

The **task doc is the only channel between lanes** — persistent, auditable, and
resumable across sessions.

**Never fork a judge.** Inherited framing anchors the verdict toward rubber-stamping.
A judge that only ever meets the work through the artifact stays independent.

### Builder session mechanics (proven — use these exact flags)

Builders are spawned and driven via the `claude` CLI, not the Agent tool:

0. **Name every builder's session up front, and register it.** Mint the id before the
   spawn (`uuidgen | tr A-Z a-z`), pass it as `--session-id <uuid>`, and record it on the
   actor with `dreamcontext goal-live actor <id> --session <uuid>` (see *Live run state*).
   That registration is what lets the app draw the builder as a live teammate in Chat:
   its brief, each step it takes, running or done, and its whole transcript one click
   away. It works however the builder runs: in the background, detached with `nohup`,
   or still going after your own session has ended. Keep `claude -p` the command's own
   executable (`nohup claude -p … &` is fine); never wrap it in a script file, which
   hides the command from the app's own recognition of a headless run.

1. **Spawn the planner** (once, at Phase 1), from the printed planner brief (Phase 1):
   ```
   CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p "$(cat "$RUN/planner-brief.md")" --session-id <plannerId> --output-format json --model opus --effort medium < /dev/null
   ```
   `< /dev/null` matters: a headless `-p` invocation with no stdin redirect can hang
   waiting for input. Always redirect stdin explicitly. The id you minted IS the
   planner's `session_id`; record it in the **Session registry** (below).

2. **Resume the planner** for a revision round (only the delta is new tokens; read-only,
   the same identity it was spawned with):
   ```
   CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p --resume <plannerId> "<the delta — new findings only>" --output-format json --model opus --effort medium < /dev/null
   ```

3. **Fork an implementer from the planner session** (Phase 4, once per task in a wave).
   `RUN=tmp/goal/<slug>` holds every brief and every run's JSON output:
   ```
   CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p --resume <plannerId> --fork-session --session-id <implId> \
     "$(cat "$RUN/brief-<TaskId>.md")" \
     --permission-mode acceptEdits --allowedTools "Write" "Edit" "Bash" \
     --output-format json --model opus --effort medium < /dev/null > "$RUN/<TaskId>-r1.json"
   ```
   **One identity for the whole lineage, always.** The planner, its resumes, every fork and
   every implementer resume run `--model opus --effort medium` with
   `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`. A fork reads the planner's context from the
   cache only when model, effort, system prompt and tool list match: an Opus planner forked
   as Sonnet was 54 of 55 measured cache misses, each re-reading the whole planner context
   at full price. Never change either on a fork or a resume.

   The prompt is the builder brief (Phase 4) read from a file, never retyped: a `-p` fork
   never loads the `goal-implementer` agent file, so the brief is ALL it sees, and a brief
   pasted into a double-quoted argument loses its backticks and quotes.

   **`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` is not optional**, on every fork and every
   resume of a builder. Without it, a check that hits the Bash tool's timeout is not killed
   but MOVED TO THE BACKGROUND; the builder then ends its turn "waiting", the `-p` process
   exits with the turn, and the notification never comes (2026-10-04: two builders looked
   hung for 39 minutes, closed with no report, and left their type-checkers running).
   With it, the same check is killed and reported as timed out, which the builder can see.

   `--fork-session` starts a **new** session that inherits the planner's full context, and
   `--session-id <implId>` (a fresh uuid you minted) names it, so you know the id before it
   runs. The planner's original session is untouched and stays resumable. Record the id in
   the registry under `impl-<taskId>`.

   **The permission flags are not optional.** A headless `-p` session has no interactive
   permission prompt: an implementer forked without them stalls at its first Write with a
   "please approve" final message and ZERO files changed (observed 2026-07-18 calendar
   run — cost a wasted spawn + an extra resume round). Builders that must write always
   get `--permission-mode acceptEdits --allowedTools "Write" "Edit" "Bash"` at fork time.
   The planner and its revision resumes stay read-only — never give them write flags.

3b. **Resume an implementer**: the next wave of an `EXECUTION: lead` run, and every FAIL
   route (wave gate, review, validation). Always with the identity and the write flags it
   was forked with; the message is a file holding exactly the next wave ("Build wave N:
   <criteria, files>") or exactly the FAIL lines / findings:
   ```
   CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p --resume <implId> "$(cat "$RUN/<TaskId>-r<N>.md")" \
     --permission-mode acceptEdits --allowedTools "Write" "Edit" "Bash" \
     --output-format json --model opus --effort medium < /dev/null > "$RUN/<TaskId>-r<N>.json"
   ```
   A resume without the write flags stalls at its first Write or Bash (rule 3). Then rule 6
   on its output.

4. **Re-fork on repeated failure** (Phase 5: the same finding after a resume; Phase 2: the
   ledger's stop on a recurring class, below): fork fresh from the planner again rather than
   continuing to resume a session that is arguing with itself.

5. **Verify on disk before trusting any builder report.** After every implementer
   run/resume returns, check `git status --porcelain` on its owned files BEFORE gating,
   reviewing, or updating the registry. A confident report plus an empty diff means the
   session never actually built — permission stall, role drift back to planner, or a
   silent error. Resume or re-fork it; never let the report stand in for the work.
   (Both failure modes are real: the 2026-07-18 permission stall and the earlier 7-lane
   role-binding drift were each caught exactly this way.)

6. **Check the report sentinel every time a builder exits.** A finished implementer's
   final message opens with `## <TaskId> report` (the builder brief requires it).
   `subtype: success` only means the turn ended, so ask the run itself:
   ```
   dreamcontext builder report "$RUN/<TaskId>-r<N>.json" <TaskId>
   ```
   It prints one line and exits 0 only for `reported`:
   - **`reported`**: on to rule 5 (`git status --porcelain` on its owned files).
   - **`unfinished`**: it ended without the sentinel, or its last line is a promise
     ("waiting for…", "still running"). Resume it ONCE, with the same flags it was forked
     with:
     ```
     CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p --resume <implId> "Finish what you were building and write your final report now." \
       --permission-mode acceptEdits --allowedTools "Write" "Edit" "Bash" \
       --output-format json --model opus --effort medium < /dev/null > "$RUN/<TaskId>-r<N+1>.json"
     ```
     A resume without the permission flags stalls at its first Bash call, exactly like
     the fork described in rule 3.
   - **`stopped`**: the run itself errored. A usage limit is a pause: resume the same
     session once the limit resets. Max turns: resume as for `unfinished`. Anything else:
     read the detail and decide.
   - **`missing`**: no result yet. Process still alive = it is working, wait. Gone = it
     crashed: re-fork it (rule 4).

   **Second miss, then escalate.** If the resumed run is `unfinished` again, stop resuming:
   check its work yourself with ONE `dreamcontext builder test <slug> --wave N --related
   <its owned files>`. Green: accept the on-disk work and write its report into the task log
   yourself. Red: re-fork it once from the planner with the exact FAIL lines (in a lead run
   the re-fork's brief is the current wave, and it replaces `impl` in the registry). A
   re-fork that misses too → ESCALATE to the user with both outputs.

**Fork base = the PLANNER session, never the orchestrator's own chat.** The
orchestrator's Claude Code conversation is not CLI-resumable — builders always branch
from the planner's CLI session, not from you.

**Keep the base lean.** Messy exploration (grepping around, reading half-relevant
files) happens in throwaway `Explore` agents dispatched *before* the fork point. A fat
base session taxes every fork that inherits it.

### Session registry (pinned format — write exactly this block into the task doc)

The orchestrator writes this block into the task's `technical_details` in Phase 3 and
keeps it updated as builders are spawned/forked. This is the literal format — do not
improvise a different shape:

```
## Session registry
planner:        <session_id>          # from claude -p --output-format json
planner-refork: <session_id | —>      # set only if a fresh re-fork happened
impl-<taskId>:  <session_id>          # one line per implementer, forked from planner
  e.g. impl-T4: abcd1234
```

Any later session can resume a builder by looking up its id here — this is what makes
a v2 goal recoverable across separate orchestrator sessions.

## Commitment ritual (do this FIRST — non-negotiable)

Before dispatching anything, **YOU MUST**:

1. **Announce**: restate the goal back to the user in one sentence, and say "I'm running
   the goal-skill v2 orchestration."
2. **Create a TodoWrite list** with the phases (tier-appropriate — see router below) as
   items. This is your accountability mechanism — a phase is not done until its exit
   gate passes.
3. **Track convergence rounds in TodoWrite**, not a fixed cap. For each loop, the todo
   text carries the live state, e.g. `Phase 2: plan review (round 2 — new findings,
   resuming planner)`. This makes the loop externally observable so you cannot silently
   loop forever or stop early.

Skipping the ritual is the first step toward abandoning the loops. Don't.

## Tier router (inline, before Phase 1)

Classify the goal S / M / L using the same thresholds `multi-review`'s router uses for
diff size/domain (see that skill for the exact bands) applied to the *estimated* scope
of the goal rather than an existing diff:

| Tier | Ceremony |
|---|---|
| **S** — trivial/small, single file or two | Skip plan review entirely. No dependency map. One serial implementer. |
| **M** — moderate, several files, one clear owner per file | 1 plan-review lens (critic). Dependency map only if more than one file-owning task exists. |
| **L** — large, cross-cutting, or many files | 2 plan-review lenses in parallel: critic, plus security on a hot path or edge-cases otherwise. Full dependency map required. |

**Hot-path override:** if the goal touches **auth, crypto, env/secrets, or database
migrations**, force tier **L** regardless of estimated size. These surfaces don't get
to skip rigor because the diff looked small.

**Model and effort, every tier:** one identity for the whole builder lineage (mechanics
rule 3): `--model opus --effort medium`, passed explicitly on the planner's spawn and every
resume and fork, so every fork reads the planner from the cache. Medium, the owner's builder rule
(and `src/lib/builder-spawn.ts`): measured on a builder lane, xhigh took 2.4x the wall time of
medium for no better code. The plan's safety comes from the clean plan reviewers of Phase 2, which
keep their own effort.

**Eco Plus (this Mac's Tasarruf modu):** the lineage's model is resolved ONCE, at the run's start:
`dreamcontext eco model builder > "$RUN/builder-model"` (prints `opus`, or `sonnet` under Eco Plus).
Every spawn line below that says `--model opus` passes the value in `$RUN/builder-model` instead, for
the whole run, whatever the setting says later (one identity per lineage, so forks keep the cache).
A run with no `builder-model` file reads as `opus`. The plan reviewers keep their own model. An
escalated run (its session respawned on Opus: `dreamcontext eco model builder` now prints `opus` while
the file says `sonnet`) writes `opus` to the file and starts every later builder on it; `dreamcontext
builder` forks, updates and resumes of a Sonnet lineage switch to Opus by themselves there.

## Orchestration flow

```mermaid
flowchart TD
    P0[Phase 0 — one batched ask to the user] --> PT[Tier router: S / M / L, hot-path override]
    PT --> P1[Phase 1 — goal-planner: spawn once, plan + dep map, opus at effort medium]
    P1 --> P2{Phase 2 — plan-reviewers, clean, parallel: all SOLID?}
    P2 -->|plan status: revise or redesign| R1[RESUME planner with plan status: whole rewrite by class]
    R1 --> P1
    P2 -->|plan status: settle, 3 rounds used| ST[RESUME planner: decide each open finding, write Settled after review, plan settle]
    ST --> P3
    P2 -->|plan status: stop class or churn, after Devam| ESC1[STOP CARD to the owner: Daralt / Böl / Devam — do NOT proceed]
    P2 -->|plan status: done| P3[Phase 3 — plan link + criteria + session registry into the task]
    P3 --> P4[Phase 4 — implementers FORK from the planner: ONE for EXECUTION lead, one per lane for fan-out]
    P4 --> GATE{wave gate, orchestrator once: type-checks + the wave's tests}
    GATE -->|FAIL| R2[RESUME the owning implementer]
    R2 --> P4
    GATE -->|pass, more waves| P4
    GATE -->|pass, last wave done| FG{final gate, once, load below cores: tests of the whole diff, build, generators, browser; the full suite only at a release cut}
    FG -->|FAIL| R2
    FG -->|PASS| P5{Phase 5 — the review the diff picks, reviewer or multi-review team, clean: PASS?}
    P5 -->|FAIL, new findings| R3[RESUME the owning implementer]
    R3 --> P4
    P5 -->|FAIL, same findings repeat| RF2[re-fork the implementer fresh]
    RF2 --> P4
    P5 -->|still stuck, or valve at 8 rounds| ESC2[ESCALATE to user — do NOT proceed]
    P5 -->|PASS| P6{Phase 6 — validation by the agreed method: a command run once by you, or goal-validator for manual/browser: PASS?}
    P6 -->|FAIL| R4[RESUME the owning implementer]
    R4 --> P4
    P6 -->|PASS| DONE[Goal reached — validation passed, mark task completed + tell the user]
```

### Phase 0 — Scope & validation method (ONE batched ask)

Before any sub-agent runs, ask the user **one batched message** covering everything you
need up front, then go hands-off until the final report:

1. Confirm the goal in one sentence ("Is this the goal: …?").
2. **"How should this goal be validated — unit/integration tests, or a manual
   checklist (the validator drives the real app in a browser)?"**
3. If the project declares **custom task fields** (`_dream_context/overrides/task.md`)
   with `ask: true`, ask for those values now (human judgment, not something to
   fabricate).
4. If the project has **roadmap objectives** (`_dream_context/core/objectives/`
   non-empty), ask which objective(s) this goal serves, unless it's obvious.

Capture all answers in TodoWrite — they are written into the task in Phase 3. **Never
skip this question.** A goal with no agreed validation method cannot be "reached" —
you'd be grading your own homework.

If you are running fully autonomously with no user available, default the validation
method to "the tests related to the change pass (`dreamcontext builder test --related`) plus tsc and a build" (the full suite belongs to the release cut, not to a goal),
record that you chose it, and surface it for confirmation.

### Phase 1 — PLAN (builder, fork once)

Do any messy pre-fork exploration in throwaway `Explore` agents first — keep the
planner's base lean. Then spawn **one** `goal-planner` CLI session per the mechanics
above, with the lineage's one identity (opus, effort medium). Record its `session_id` in the
Session registry.

**Planner brief — printed, filled, passed as a file.** Print it with `dreamcontext goal-live
recipe planner-brief`, fill its `<placeholders>` (the confirmed goal, the owner's decisions,
the Validation method, the skills and patterns to load: `design` for any goal with UI), write
it to `$RUN/planner-brief.md` and spawn with `"$(cat "$RUN/planner-brief.md")"`. Never retype
it: a `claude -p` planner never loads the goal-planner agent file, so the brief is its whole
mandate. It carries the rule a hand-typed brief lost on 2026-10-13, when a mobile-to-web run
shipped a PWA that was not responsive and opened with errors: the plan writes down what the
owner will notice in the first 30 seconds of opening the result, and a goal the owner opens
ends on an OBSERVED criterion (opened at a phone and a desktop width, screenshots).

It writes a **file-by-file plan** at contract level to the `plan.md` that `plan open` named
(Phase 2 opens the ledger first; give the planner that path in its brief); it does NOT write
code or the task doc. A plan that says "update the relevant files" is rejected — resume it
with that feedback.

For **M** and **L** tiers, the plan must also include a **dependency-map table** with
exactly these columns:

`task | files owned | depends on | wave | contract`

Safety rules the planner must apply when building the map:
- **Same file → same lane.** Tasks that touch the same file are auto-dependent — never
  scheduled in the same wave.
- **Contracts pinned.** Exact signatures/types for every cross-task interface, so
  parallel tasks can't diverge.
- **The plan decides how it runs.** The map opens with `EXECUTION: lead` (the default: ONE
  implementer builds the waves in order) or `EXECUTION: fan-out: <why>` (one implementer per
  lane, in parallel), only for work one session cannot hold. Measured on blind-graded runs,
  one builder with the plan matched parallel builders on quality at about 60% of their
  cost. A reviewer flags a line that does not fit the work as Major.
- **Lanes are the truly disjoint file groups** of a wave, with no fixed count. The map
  exists only for M/L tiers — S is one serial implement, no map.
- **Split only where it pays** (2026-12-06: Tilki's calendar redesign split into W1-W7 and
  then 9 sub-waves, each closing on e2e, a 25-state pixel gate, screenshots and a reviewer;
  52% of its 14.5 active hours went to proving). A new wave only where a real dependency
  forces an order; a new child only where one session cannot hold the work (big jobs handed
  off to a fresh session 26 times, 2026-12-05) or parts run at the same time on a pinned
  contract. Work one session can build stays ONE wave and ONE child, whatever areas it
  crosses. A wave closes on its type-check and its own tests; whole-screen and regression
  gates (pixel or visual equality, e2e suites, screenshot sets, cross-branch merge checks) and
  the reviewer run ONCE, at the end of the build. Risk work (money, auth and security,
  secrets, data migrations, outbound messages) keeps its own heavy path.
- **A wave is a level of the dependency graph, not a step number.** Each wave names the
  waves it waits for (`W3 (after W1)`); its level is one more than the highest of those. A
  wave that uses only names a contract pins (a route, a type, a field) waits for the wave
  that PINS them, never for the wave that implements them: two waves on W1's contract are
  both `after W1`, one level, not a chain. Waves of one level run at the same time in
  separate sessions, and one merge-and-test step follows each level. A chain the
  dependencies do not force is a Major `map` finding (measured 2026-11-08: a five-wave
  plan written as one chain was three levels).
- **Waves live inside the ONE task** (owner, 2026-11-09). The task keeps the goal, every
  wave's criteria, the Validation method and the WAVE MAP; each wave's progress, ticks and
  `wN green` line are logged on it. Never open a sub-task per wave. Open a task only for big work (more than ~3 files, or several sessions). Small fix: no task, say it in your last reply. Big work: ONE task; log its steps and waves inside it. A sub-task only for a part of big work that is delivered and checked on its own, never one per step or wave. Before opening, recall: if a task for the same work exists, use it. A Super child never opens one: the Super does. Work this small
  is not a goal-skill run.
- **Compiled artifacts marked.** A wave consumes the source of earlier waves, not their
  build output. When a task genuinely consumes a compiled artifact (it runs `dist/`, reads
  a generated manifest), its `depends on` cell says so explicitly, e.g.
  `T2 + build:cli`. That mark is the only thing that pulls a heavy step forward into a
  wave gate.

### Phase 2 — PLAN REVIEW (judges, clean, parallel, through the plan ledger)

The loop converges on **classes, not rounds** (owner, 2026-11-08: the Telegram plan ran 30
rounds; 42% of its findings after round 1 were holes the previous fix opened, each lens saw
only its own summarized findings, and "the same finding" meant the same words). The ledger
records what happened and `dreamcontext plan status` computes the rest, on every tool alike.

**Open it before Phase 1 writes a word.** The task exists from intake (`tasks create` moves
here from Phase 3), so the plan names it from round 1:

```bash
dreamcontext tasks create "<sentence-style goal name>" -p high -w "<why>"
dreamcontext plan open <plan> --task <slug> --goal "<one sentence>" --lenses critic
```

The planner writes the plan (at contract level, PLAN_SHAPE_RULES in its brief) to the
`plan.md` that `plan open` names. **A plan with no risk in it gets ONE critic (effort medium)
and ONE round**, then the planner settles what is open (`--lenses critic`). A risk plan
(money, auth and security, secrets, data migrations, outbound messages, a hot path) opens
with the pair, `--lenses critic,<security|edge-cases>`, and gets three rounds. Lenses (M and
L tiers; S skips this phase):
- **critic** — correctness/assumptions and scope, and (when a dep map exists) whether the
  map itself is safe: contracts pinned, no same-file tasks in the same wave, waves acyclic,
  a wave that could merge, an `EXECUTION:` line that fits the work. And what the owner will
  notice on first opening the result: is each of those a criterion, and does a goal the
  owner opens end on an observed one?
- **security** — on a hot path (auth, crypto, secrets, money, migrations, outbound
  messages).
- **edge-cases** — otherwise: empty/null, concurrency, partial failure, retries, rollback.
- **pragmatist** — risk plans only; joins round 1 and the round after an owner addition only: proposes cuts,
  deferrals and premise questions for the owner, never blocks. (This reverses commit
  46675642's "no pragmatist in Phase 2" for those two rounds only.)

**Each round:**
1. `dreamcontext plan packet <plan> --lens <lens>` for each lens: it opens the round (only
   when no stop stands and plan.md changed) and writes the packet, the ONE thing a lens
   reads: the plan snapshot, its Decisions / Out of scope / Environment / Changes, the
   previous round's raw reviews of ALL lenses verbatim, the open finding ids, accepted ids,
   known classes and the review rules. Never hand-write a review prompt and never seed it
   with hypotheses: the lead adds only the lens name.
2. Dispatch the `goal-plan-reviewer` Agent-tool subagents in parallel, in a single message,
   each fed only its packet. Each returns `SOLID | NEEDS_WORK` and the FULL current list of
   blocking findings (`id`, `class`, `kind`), closing its own ids it no longer holds.
3. Save each reply verbatim and `dreamcontext plan record <plan> --lens <lens> --file <path>`.
   A malformed reply is `UNPARSED`, a dead one `--abandon`: re-dispatch it into the same
   round (`plan packet` again); it is never counted.
4. `dreamcontext plan status <plan>` prints the ONE next action and its round (pass that number
   to `goal-live --round N`).

**Severity is calibrated.** Only a Critical or Major blocks, and a Major only when the fix
changes a contract, a gate, a criterion, the wave map or the approach: a local fix is a build
note, a Minor never costs a round.

**Convergence is computed by the ledger and enforced by `packet`:**
- `revise` → `--resume` the same planner with `plan status`'s output: fix each finding's
  CLASS everywhere it applies, verify a reviewer's suggestion against the code, rewrite the
  plan whole and replace `## Changes in this revision`.
- `redesign <class>` (a class in its 2nd counted round) → the planner moves the fix to the
  layer covering the whole class; the next round opens only when Changes carries
  `redesign: <class> | <the new layer>`.
- `settle` (**3 rounds per plan, never reset** by an owner addition, a new session or a
  split; the ceiling reached with findings open) → `--resume` the planner with `plan status`'s
  output: it decides each open Major itself (fix it in the plan, cut the part carrying it, or
  keep the plan and say why), writes one `settled: <id> | <decision>`
  line per id under `## Settled after review`, then `dreamcontext plan settle <plan>` ends the
  loop. No fourth round and no owner card: a call the planner can make is not his. The settled
  revision is linked as not re-reviewed, so Phase 5's review reads those parts with care.
- `stop budget` with a **Critical** open at the ceiling (a Critical never settles on the
  planner's word), or `stop class` (3rd counted round) or `stop churn` (3 rounds not falling, a
  new class each) after the owner's Devam lifted the ceiling (with only Majors open the ceiling
  outranks a class stop on the same round) → **ESCALATE**: ask `plan status`'s stop card as an owner card, recommendation
  first (**Daralt** cut the feature carrying the class; **Böl** cut that part into a follow-up
  task, its findings become criteria, this plan is rewritten and reviewed once more; **Devam**
  unlimited rounds, a recurring class still stops). Record his pick with `plan decide`; never
  proceed past a stop, and an open Critical is never dropped.
- `done` (both lenses SOLID, or every open Major owner-accepted; nothing open) → Phase 3. The
  owner saying "stop reviewing, go to ready" is `plan decide <plan> close`, never one more round.
- An owner addition is priced first (a new trust boundary or outbound surface): a done plan
  goes to build and the addition gets a new plan; otherwise `plan decide add` (whole rewrite,
  the pragmatist next round, rounds keep counting).

### Phase 3 — TASK DOC + SESSION REGISTRY (the validated plan becomes the source of truth)

Once `plan status` says `done`, the reviewed plan goes into the task Phase 2 opened — the
existing task system is the single source of truth from here on (no parallel doc), and **you
are its single writer**. `plan link` writes the final round's snapshot (Contracts, Wave map,
Build notes, plan path) into `technical_details` behind the plan gate (an open Critical, an
unaccepted open Major or a plan not done refuses it, and refuses `tasks ready` and the Develop
button too); never hand-insert the plan:

```bash
dreamcontext plan link <plan>
dreamcontext tasks insert <slug> acceptance_criteria "<criterion>"   # one per criterion
dreamcontext tasks insert <slug> acceptance_criteria "Validation method: <user choice>"
dreamcontext tasks insert <slug> technical_details "<the Session registry block, pinned format above>"
dreamcontext tasks insert <slug> constraints "<decisions, out-of-scope>"
dreamcontext tasks status <slug> in_progress "plan validated; implementing"
```

When Phase 2 created the task, `<slug>` already exists: never create a second one.

Link the task to any confirmed roadmap objectives (`tasks create --objectives a,b` or
`dreamcontext tasks objectives <slug> a,b`). Never leave an obviously-serving task
unlinked, and never overwrite an existing non-empty `objectives:` list.

If the project declares custom required task fields, set each with `--field
key=value` on create — `tasks create` hard-fails otherwise.

**Log a phase timestamp** (`dreamcontext tasks log <slug> "PHASE TIMESTAMPS — P3 task
doc <time>"`) — do this at every phase transition from here on, so the final report
gets a timing breakdown for free.

### Phase 4 — IMPLEMENT (builders, fork + resume, as the plan's EXECUTION line says)

The map's `EXECUTION:` line decides how the waves are built; you never re-decide it. A line
that turns out not to fit the work is a broken plan: back to Phase 1/2, or escalate.

- **`EXECUTION: lead`** (and every S tier): fork ONE implementer from the **planner** session
  per the mechanics above (`--resume <plannerId> --fork-session`), registry key `impl`, with
  wave 1 in its brief. After its wave gate is green, `--resume` the same session with the
  next wave ("Build wave N: <criteria, files>", mechanics rule 3b). One builder carries the whole plan from wave
  to wave: no handoff, no lane coordination.
- **`EXECUTION: fan-out`**: fork one implementer per lane of the wave from the planner, every
  lane at once on a quiet machine (load check below). Capture each fork's `session_id` into
  the registry under `impl-<taskId>`.

**Every implementer builds to the code standard** — non-negotiable. It is printed inside the
builder brief and built into the `goal-implementer` agent, so no skill load is needed.

**Builder brief — printed, filled, passed as a file.** Print the template with
`dreamcontext goal-live recipe builder-brief`, fill its `<placeholders>` (the task id, the
slug, the files it owns: a lane's files, or in a lead run wave 1's files), write it to
`$RUN/brief-<TaskId>.md` and fork with `"$(cat "$RUN/brief-<TaskId>.md")"` (mechanics rule
3). Never retype it: it ships with the CLI, so it matches this install, and a retyped brief
is how the 2026-10-04 builders were told to scope their checks and still ran the full
suite. Its rules, in short:

- **Write the tests, run none of them**: no test runner, no type-check, no build. You run
  ONE check for the whole wave (the wave gate) and resume the owner with exactly what
  failed. Measured 2026-10-11: checks were 40% of a builder's active time (median 19 runs
  each, all through one repo-wide lock).
- **Nothing in the background, never end the turn "waiting"**: no `run_in_background`, `&`,
  `nohup` or Monitor wait. A `-p` session ends with its turn; nothing it backgrounds reports.
- **Outside its files = reported, never fixed.**
- **The sentinel**: the final message opens with `## <TaskId> report`.

**Load check before every wave**, and before the final gate:

```bash
dreamcontext builder load --reap
```

It prints `cores N load1 X busy|quiet` (from Node, so no `uptime` locale or `nproc`
surprises) and kills, listing each, the type-checkers and test runners of this repo whose
parent is gone: what a builder's backgrounded check leaves behind when its session exits.
On 2026-10-04 three builders plus other sessions pushed the load to 50–107 on 8 cores: one
CLI call went from 0.3 s to 20 s and an integration suite that is 42/42 on a quiet machine
went red on 29 timeouts. `quiet` = start every lane of a fan-out wave at once (a builder that
runs no checks costs the machine little). `busy` = **2 builders at a time**; the rest of the
wave starts as those finish.

Wave execution rules (mirrors the dependency map exactly):
- Implementers only touch the files listed as `files owned` for their task — this is
  what makes the parallel waves safe.
- **Report ≠ work.** When a builder exits, first the sentinel (mechanics rule 6), then
  verify its owned files actually changed on disk (`git status --porcelain` — mechanics
  rule 5). Empty diff + confident report = the fork stalled or drifted; resume/re-fork
  before anything else.
- **Wave gate = the type-checks + this wave's tests, run once by you.** After every
  builder of the wave has reported, ONE call:
  ```bash
  dreamcontext builder test <slug> --wave N --related <every path the wave changed> --also <tests that read a changed file by path>
  ```
  It type-checks each package the wave touched and runs the tests that import the changes,
  through the heavy lock, and prints `FAIL: <key>` per failure (exit 0 green, 1 failures,
  75 = nothing ran, run it again). You run it once, never each builder. A FAIL routes back
  to `--resume` (mechanics rule 3b) on the **specific owning implementer** (in a lead run,
  the one implementer) with exactly its FAIL lines — not a broader re-implement — then
  `builder test <slug> --wave N --failed --related <files the fix changed>`. A key marked
  `FAILED 2x` after a second fix → escalate.
- **Browser verify scripts run at the END of a wave.** Prove behaviour with unit tests first;
  run the verify script once when the wave is done (plus once after a fix for a red it found),
  never after every small edit. A red re-runs only the failing step, not the whole chain. The
  same script red 3 times in a row → stop and report to the user; do not loop on it (measured
  2026-10-25: 15-71 runs per job, ~31% red, mostly the script's own bugs).
- **Heavy steps run once, at the final gate**, after the last wave and before Phase 5:
  the tests of the whole diff (`builder test <slug> --wave final --related <every changed file>`,
  plus the CLI-spawn and integration tests it touches), `build` / `build:cli`, `gen:*` scripts
  (e.g. `gen:cli-manifest`), browser verification (a verify script runs through the heavy
  lock, in the background: `dreamcontext builder heavy --max-wait 1200 -- node
  scripts/verify/<x>.mjs`, never beside tests), and the **observed check** whenever a
  criterion is about what the owner sees: you open the result in the real app or a headless
  browser at a phone (390 px) and a desktop (1440 px) width, record console errors and failed
  requests, take a screenshot of each that you READ, and log the paths and the output.
  Errors, overflow or a broken layout = a red gate, routed like any other. A later wave
  works from source, so a wave gate does not need them. The one exception: a task whose `depends on` cell the
  planner marked with a compiled artifact (`+ build:cli`) gets that build pulled forward
  into the gate of the wave before it.
- **A wait never outlives one Bash call.** `builder heavy` stands in line for 100 s at most per call
  (a Bash call is cut at 120 s). If the line is still full it goes on by itself as a detached runner
  and prints `dreamcontext builder heavy --wait <id>` (exit 78 = not passed yet, never treat it as green): run exactly that line (each call waits up to
  100 s; repeat it until it prints the exit). Never retry the original command and never wrap it
  in your own timeout: the place in line is kept and a retry only adds a second waiter.
- **The full suite is the release cut's, not a goal's.** The full suite runs once per release cut, after its build, started with `builder heavy --detach` and followed with `--wait <id>`; a red full run is never run again: its red files are kept, and `dreamcontext builder test --failed` (no task needed) reruns only them plus the tests related to what changed since. A failing
  gate re-runs only what failed (`--failed`), never the whole chain.
- **Never twice.** The final gate runs every heavy step the change needs, in dependency
  order: the build first whenever integration tests or a browser check need compiled
  output. Phase 6 then never re-runs a step the final gate already ran on the same tree: a
  command validation method the final gate covered is cited from the final gate's logged
  command and output (the tree has not changed since). Only a step the final gate did not
  run is run at Phase 6. A manual or browser validation method is not a final-gate step:
  the validator owns it, so the final gate skips it.
- **Run the final gate on a quiet machine, but not forever.** `dreamcontext builder load
  --reap` until it says `quiet`, checking every ~60 s for at most 15 minutes. Still
  `busy` after that: run it anyway, through the heavy lock with at most 2 test workers,
  and record the load line next to the results. A red that is a timeout under load is
  not "the code is broken": record the load line, wait, and re-run it before you route
  anything to an implementer.
- **You are the single writer of the task doc and dependency map.** Implementers report
  progress and status back to you; they never edit the map or registry directly, and
  never write to the task doc concurrently with each other.
- The dependency map (and this wave discipline) exists only for M/L tiers; S tier is
  one implementer with no map, gated once like a single wave.

On a re-implement after a FAIL, `--resume` the owning implementer's session (mechanics rule
3b) with the **specific** failure — don't churn unrelated code, and don't re-explain what it already
knows from its own context.

Log a phase timestamp at the start and end of each wave.

### Phase 5 — CODE REVIEW (judge, clean, once)

**Full code review runs once, after the last wave and its final gate** — per-wave gates
are type-checks + the wave's tests only, not a full review.

**The diff picks the review, not you.** First dispatch ONE `review-router` (Agent tool) with
the base ref and the run's paths, write its reply to `$RUN/route.md`, and run:

```bash
dreamcontext builder review-pick "$RUN/route.md"
```

It prints `reviewer: <why>`, or `multi-review: <why>; team: <agents>`. Log the line to the
task; never override it. Exit 2 = no plan in the reply: run the router once more; exit 2
again = the team without a plan: `review-edge-cases` and the `reviewer` on every path, plus
`review-frontend` on the UI files and `review-security` on any auth, secret, env or endpoint
file. No `review-*` agents in this project? General-purpose agents with the same mandates.

- **`reviewer`** (a small or one-area diff): the existing **`reviewer`** agent (do NOT create a
  new one), clean context. Tell it the base ref/branch so it runs `git diff` **itself** — do
  not paste a raw diff into its prompt.
- **`multi-review`** (a Full tier, a hot path, UI plus another area, or areas it cannot read):
  exactly the team the line names (`review-edge-cases` always, then each named specialist, and
  the `reviewer` when no specialist is named; model opus), in parallel in ONE message, each
  given its scope from the plan (every path when it names none), the base ref and the task's
  criteria. Each member's raw review is recorded on its own, never merged into one report:
  never drop or downgrade a
  Critical or Major. Any Critical or Major = FAIL.

The loop below is the same for both, and it is the Develop review loop (`dreamcontext builder
review`, the plan's ledger in code mode): `builder review open <slug> --lenses <reviewer|the
team> --start <base tree>`, then per judge `builder review packet <slug> --lens <judge> --tree
<NOW> --paths <its scope>`, dispatched with only "Read <the packet path> and follow it.", and
`builder review record` with its raw reply. After a team FAIL, the fresh re-check is one specialist
for each that raised a blocking finding, fed only its previous findings word for word and the
files the fix changed (the next packet does it); the router does not run again.

**Convergence by signal:** (`builder review status <slug>` prints the one next action)
- `done` (every judge PASS) → proceed to Phase 6.
- `revise` → `--resume` the specific owning implementer with the failure
  (mechanics rule 3b) and the class rule: fix each finding's class on every sibling path, in
  one place, and verify any code a reviewer suggests before using it. Write `changes.md` in the
  loop folder from its report (one `sweep: <class> | <paths checked> | <the one place>` line per
  open class); the next packet refuses without it. A Major counts only with a concrete harm.
- An id re-stated after a resume → re-fork that implementer fresh from the planner and retry.
- `redesign` (a class in its 2nd counted round) → the fix moves to the one layer covering the
  class, named in a `redesign:` line.
- `stop` (a class in its 3rd counted round) → **ESCALATE to the user** with the stop card it
  prints, as an owner card; record his pick with `builder review decide`. Rounds are never
  capped: the class stop is the brake, never "proceed anyway".

### Phase 6 — VALIDATE (evidence by the agreed method — the real gate)

Run `dreamcontext builder load --reap` first and dispatch on `quiet` (the same bounded
wait as the final gate): validation runs the heavy steps the final gate left to it. Then
the **user-chosen validation method** recorded in the task decides who validates:
- **A command** (a test suite, a build, a script): run it yourself, ONCE, through
  `dreamcontext builder heavy --`, and log the exact command and its output; when the final
  gate already ran it on this same tree, cite that logged run instead of running it again. The command's
  real output IS the evidence; a judge re-running it adds nothing (measured: the validator
  agent found 0 product bugs in 35 runs).
- **Manual, or a browser check**: dispatch **one** `goal-validator` (opus, clean
  context). It drives the real app, proves the result with screenshots and a video of the
  flow, and returns `PASS | FAIL` with evidence.
- **Whatever the method, an OBSERVED criterion** (what the owner sees on opening the result)
  is ticked from the final gate's observed check: cite its logged screenshots, which you READ,
  and its console output; you never open the app a second time on the same tree. A validator
  run adds its screenshots to that evidence, never replaces it. Green tests never tick it.

A FAIL that is a timeout under a `busy` load line is re-run on a quiet machine before it is
routed to anyone.

- **FAIL** → append the failure report to the task (`dreamcontext tasks log`), and route
  back to Phase 4 — `--resume` the owning implementer with the specific failure (mechanics
  rule 3b). Loop
  IMPLEMENT → REVIEW → VALIDATE until validation PASSES.
- **PASS** → the goal is reached. Close it:
  `dreamcontext tasks status <slug> completed "all criteria met; validation passed via
  <method>"`, log the final phase timestamp, then **tell the user it's done** — what
  shipped, the evidence, and the phase-timing report assembled from your logged
  timestamps. Only leave it in `in_review` instead if the validation surfaced something
  a human should still eyeball before closing.

## Live run state + viewer

goal-skill maintains one live state file **per orchestrator session**:
concurrent runs in different sessions each get their own file and never clobber each
other. **The primary surface is the dreamcontext app**: the quest map (above the
composer in Terminal view, on the live rail in Chat view) + the dock chip render your run
automatically, via the dashboard server. Nothing to start, nothing to announce. Do NOT
start the standalone viewer or point the user at localhost unless they explicitly ask
for a browser view outside the app (then: `node .claude/skills/goal-skill/assets/goal-skill-viewer.cjs` →
`http://localhost:4747`).

**The writer is the `dreamcontext goal-live` CLI, never a hand-written JSON file.** It
keeps the append-only history and lineage arrays for you, stamps your session, writes
atomically, sweeps abandoned runs (older than 3h) on `start`, is silent on success and
always exits 0, so it can never break a chain or block a phase. It is telemetry, not a
gate.

### The one rule: a goal-live call is never its own step

Every `dreamcontext goal-live` call either rides **chained with `&&`** onto the Bash call
it describes (the `claude -p …`, the `tasks log`, the `tasks status`), or is a parallel
Bash call placed **FIRST in the same message** as the Agent dispatches it records. A
standalone goal-live step is bookkeeping the user has to read past in the team log.

```bash
# Run start (right after the goal is confirmed): the file, the plan phase, the planner, in one step
dreamcontext goal-live start --goal <slug> && dreamcontext goal-live phase plan && dreamcontext goal-live actor planner --kind spawn --session <plannerId> && CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p "$(cat "$RUN/planner-brief.md")" --session-id <plannerId> --output-format json --model opus --effort medium < /dev/null
```

```bash
# Planner revision round N: the planner picks up where it left off
dreamcontext goal-live phase plan && dreamcontext goal-live actor planner --kind resume --round N --session <plannerId> && CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p --resume <plannerId> "<the delta>" --output-format json --model opus --effort medium < /dev/null
```

```bash
# first call of the dispatch message: plan review round N, then the goal-plan-reviewer Agent calls
dreamcontext goal-live phase review && dreamcontext goal-live actor critic,edge-cases --kind fresh --round N
```

```bash
# Verdicts ride on the next real step (here: the planner revision it triggers)
dreamcontext goal-live state critic=NEEDS_WORK edge-cases=SOLID && CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p --resume <plannerId> "<the delta>" --output-format json --model opus --effort medium < /dev/null
```

```bash
# Implementer forks: one actor call per lane (a --session names ONE run), each lane its own minted id
dreamcontext goal-live phase impl --wave 1 --waves 3 && dreamcontext goal-live actor "T1=Role registry" --role implementer --kind fork --from planner --context-of <plannerId> --session <T1Id> && dreamcontext goal-live actor "T2=Tokens" --role implementer --kind fork --from planner --context-of <plannerId> --session <T2Id> && (CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p --resume <plannerId> --fork-session --session-id <T1Id> "$(cat "$RUN/brief-T1.md")" --permission-mode acceptEdits --allowedTools "Write" "Edit" "Bash" --output-format json --model opus --effort medium < /dev/null > "$RUN/T1-r1.json" & CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude -p --resume <plannerId> --fork-session --session-id <T2Id> "$(cat "$RUN/brief-T2.md")" --permission-mode acceptEdits --allowedTools "Write" "Edit" "Bash" --output-format json --model opus --effort medium < /dev/null > "$RUN/T2-r1.json" & wait)
```

```bash
# first call of the dispatch message: code review round N (validator: phase validate, actor validator)
dreamcontext goal-live phase codereview && dreamcontext goal-live actor reviewer --kind fresh --round N
```

```bash
# Success end: the done file STAYS, so the win beat and the "How this was built" receipt remain reachable
dreamcontext tasks status <slug> completed "all criteria met; validation passed via <method>" && dreamcontext goal-live phase done
```

```bash
# Sign-off end (left for a human): the done file stays here too
dreamcontext tasks status <slug> in_review "<what a human should eyeball>" && dreamcontext goal-live phase done
```

```bash
# Escalation or abort ONLY: the one path that removes your file
dreamcontext tasks log <slug> "escalated: <the finding that survived a fix>" && dreamcontext goal-live clear
```

The done file ages out on its own after 3h, or the next `start` in your session
overwrites it. Another session's file is never yours to touch.

**Register every `claude -p` builder with `--session <uuid>`** (the same id it was started
with via `--session-id`). The app then reads that run's own transcript and draws it in
Chat as a teammate: its brief, its live steps, running or done, and its report when it
lands. Status is read from the run itself, so a builder that crashed never shows as
running, and one you forgot to mark `done` still shows as finished. Judges dispatched
through the Agent tool need no `--session`: the app already sees them.

The registration is also what keeps a builder out of sleep debt: the hooks read it and record
the builder's session as spawned (score 0, no auto-bookmarks, no sleep directive), since your
own session already carries the run. Register BEFORE the spawn, as the one-liners above do. A
builder that is nohup'd and never registered scores as a full session of its own.

**Never write a `ctx` number yourself.** `--context-of <sessionId>` names the session
whose context the forks INHERIT (the planner's `session_id` from the Session registry);
the CLI measures it from that session's own transcript and records it on fork events
only. If it cannot measure, the number is simply absent, and the app shows none.

### Command reference

```
dreamcontext goal-live start --goal <slug> [--mode goal|develop]
dreamcontext goal-live phase <plan|review|task|impl|codereview|validate|done> [--wave N] [--waves N]
dreamcontext goal-live actor <id[=name],…> --kind <spawn|fork|resume|fresh> [--role <role>] [--from <id>] [--round N] [--context-of <sessionId>] [--session <uuid>] [--wave N]
dreamcontext goal-live state <id=word> [<id=word> …] [--wave N]
dreamcontext goal-live recipe develop|fan-out|builder-brief|planner-brief
dreamcontext builder load [--reap] | heavy [--max-wait <s>] -- <cmd> | report <file> <TaskId> | review-pick <file>
dreamcontext builder test <slug> --wave N|final [--related <paths>] [--also <tests>] [--failed]
dreamcontext goal-live clear
```

- `actor` ids are comma-separated `id[=name]`. The role defaults to the id when the id is
  a role (`planner`, `critic`, `pragmatist`, `edge-cases`, `security`, `reviewer`,
  `validator`); otherwise pass `--role` (implementer lanes: `--role implementer`).
- `--kind`: `spawn` (a new builder briefed), `fork` (a builder that starts with another
  one's full context), `resume` (a builder picked up where it left off), `fresh` (a
  judge that sees only the artifact).
- `state` words: `run | done | wait | fail`, or a verdict `SOLID | NEEDS_WORK | PASS |
  FAIL` (which also marks the actor done).
- `--session <uuid>`: the actor's own `claude -p --session-id` (a UUID). One id per call,
  since a run belongs to one actor. For a `resume` it is the resumed run's existing id.
- `clear` is for escalation and abort only, never for the success path.
- `recipe planner-brief` prints the brief the planner is spawned with (Phase 1).
- `recipe builder-brief` prints the brief every implementer is forked with (Phase 4). `builder`
  is not telemetry: `heavy` and `report` exit non-zero on purpose (see Phase 4 and mechanics rule 6).
- `--mode develop`, `--wave` and `recipe develop|fan-out` belong to **Develop mode chats**,
  not to this orchestrator. A Develop run writes the same file with `mode: develop`: the
  chat's lead builds each wave itself (`--wave N`) and checks it with `builder test`, ONE
  clean reviewer judges the whole change at the end, and a validator runs only on the
  owner's request; a plan marked `EXECUTION: fan-out` runs builders per lane
  (`w<N>-<lane>`) by `recipe fan-out`. `start` adopts the run on a reopen or handoff instead
  of wiping it. This skill follows the same evidence: the plan's `EXECUTION:` line, builders
  that run no checks, one review at Phase 5.

### What the file holds (schema reference)

The CLI writes this shape; you never do. Every field past `phase` is optional, and a
file written by an older skill (no `judges`, `history`, `lineage`, anonymous forks)
still renders.

```json
{"goal":"<slug>","session":"<CLAUDE_CODE_SESSION_ID>",
 "started":"2026-09-25T10:00:00Z","updated":"2026-09-25T10:42:00Z",
 "phase":"impl","iters":{"plan":2,"review":2,"impl":1},
 "impl":{"wave":1,"waves":3,"forks":[{"s":"done","id":"T1","name":"Role registry","role":"implementer"},{"s":"run","id":"T2","name":"Tokens","role":"implementer"}]},
 "judges":[{"s":"done","id":"critic","role":"critic","v":"SOLID"}],
 "history":[{"p":"plan","at":"2026-09-25T10:00:00Z"},{"p":"review","at":"2026-09-25T10:12:00Z"},{"p":"impl","at":"2026-09-25T10:30:00Z"}],
 "lineage":[{"a":"planner","role":"planner","k":"spawn","r":1,"at":"2026-09-25T10:00:00Z","sid":"4e413671-2b2d-41df-a8f9-ce84afce4f7c"},
            {"a":"critic","role":"critic","k":"fresh","r":1,"at":"2026-09-25T10:12:00Z"},
            {"a":"planner","role":"planner","k":"resume","r":2,"at":"2026-09-25T10:20:00Z"},
            {"a":"T1","role":"implementer","k":"fork","from":"planner","name":"Role registry","at":"2026-09-25T10:30:00Z","ctx":182000,"sid":"9e3811bf-e4d8-45a1-bcb5-ede8e7dff5d6"}]}
```

- `phase`: `plan | review | task | impl | codereview | validate | done`.
- `iters.<phase>`: how many times that phase ran. The quest map shows it as a round
  counter.
- `impl.forks[]`: one per implementer lane (`s` = `run | done | wait | fail`, plus
  `id` / `name` / `role`); `judges[]`: the judges seated for the current phase, with
  their verdict in `v`.
- `history[]`: every phase change, oldest first (last 40 kept).
- `lineage[]`: who briefed, copied or brought back whom (last 120 kept; `impl.forks` keeps
  the last 24). It is what the app's "How this was built" receipt is drawn from.
- Develop runs only (`mode: develop`): `tab` (the owning chat pane), `reviewed` (the highest
  wave whose reviewer passed), `w` on history entries, forks and lineage (the wave), and `v`
  on lineage (a verdict that outlives the seat it was given in). A goal-skill file carries
  none of them.

Standalone viewer and demo:

- **Optional standalone viewer** (on request only): `.claude/skills/goal-skill/assets/goal-skill-viewer.cjs`
  serves `http://localhost:4747`: phase nodes with arrows, loop-back arcs that glow
  hotter per iteration, implementer forks as satellite dots, wave counter, and a
  run-switcher chip row when more than one session has a live run. Same JSON, no extra
  upkeep.
- `node .claude/skills/goal-skill/assets/goal-skill-demo.cjs` drives a fake run through every phase, lineage
  included, to demo the live surfaces without spawning agents.

## Convergence rules (how the loops end)

- **The plan loop (Phase 2) converges on classes, computed by the ledger.** `plan status`
  decides: revise, redesign (a class in its 2nd counted round), settle (the ceiling of **1
  round for a plan with no risk, 3 rounds for a risk plan, never reset**: the planner decides what is open and writes it down, no owner
  card), or stop (a class in its 3rd counted round or churn, after Devam) with an owner stop
  card; `plan packet` refuses the next round while a stop or the ceiling stands. Only a Critical or Major
  finding is blocking; a Minor never costs a round. Repeats are tracked by id and class,
  never by wording.
- **The code-review loop (Phase 5)** runs on the same ledger (`builder review`): all judges
  PASS → proceed. Blocking findings → resume the builder with them and the class rule, then a
  fresh re-check from the CLI's packet. An id re-stated after a resume → one fresh re-fork,
  then retry. A class in its 3rd counted round → the owner's stop card; rounds are never
  capped, and nothing declares "good enough" and proceeds.
- Before each loop-back, update the TodoWrite round state so the loop stays externally
  observable.
- "Reached the goal" is defined by Phase 6 validation passing — nothing else.

## Red Flags — STOP, you're about to break the loop

| Thought | Reality |
|---|---|
| "The plan looks fine, I'll skip plan review." | Plan review is mandatory for M/L tiers. You are not the reviewer. Dispatch them. |
| "The reviewer said NEEDS_WORK, but its finding looks minor to me — proceed." | NEEDS_WORK carries a Critical or Major by the reviewer's ladder, and the verdict is the reviewer's. Resume, re-fork, or escalate — never skip. (Minors alone come back SOLID: that is when you proceed.) |
| "The plan says lead, but parallel lanes would be faster." | The plan's `EXECUTION:` line decides. Measured on 2-3-lane work, parallel builders were slower and dearer for the same quality. A line that does not fit is a plan fix, not your call. |
| "I'll just implement it myself, dispatching is overhead." | The orchestrator never writes production code. Fork an implementer. |
| "Validation is flaky, I'll mark it passed." | A flaky or skipped validation is a FAIL. No PASS without evidence. |
| "I'll let the implementer review its own work." | Self-review is not review. Use the clean-context `reviewer`. |
| "I'll skip asking the user how to validate, tests are obviously the way." | Phase 0 is non-negotiable. Validation criteria are the user's call. |
| "We've resumed this planner 6 times, but I think the next round fixes it." | Repetition is the signal to re-fork, not to keep resuming a session arguing with itself. |
| "We hit the ceiling — 3 rounds, let's just ship it as is." | The ceiling ends the reviews, not the thinking: every open finding gets a written decision under `## Settled after review` and `plan settle` checks each one. |
| "One more round would settle it; let's ask the owner for it." | 3 rounds per plan, never reset by an addition, a new session or a split. Past them the planner decides; the owner is not asked for a round. |
| "The reviewer's suggested fix looks right, paste it in." | A suggestion is a hypothesis: about a sixth of one long plan's findings came from pasted, unverified fixes. Verify it against the code, fix the class at one layer, rewrite the plan whole. |
| "The stop card is just a formality, I'll answer Devam for the owner." | The card is the owner's. Neither you nor a Super Agent answers it; record his words with `plan decide`. |
| "I'll fork a judge so it doesn't have to re-read the diff." | Never fork a judge — inherited framing produces a rubber stamp, not a verdict. |
| "Two implementers can both touch the task doc, I'll sort it out after." | You are the single writer. Implementers report to you; they never write the map/registry. |
| "I'll mark it complete because I *think* it's done." | Done is defined by Phase 6 validation passing with evidence — not by your hunch. |
| "Tests are green, so the screen works." | Green tests on an app that does not open are not evidence. Open it at a phone and a desktop width and read the screenshots. |
| "The implementer's report says it built everything — on to review." | Reports lie when forks stall (permission gate) or drift (role-binding). `git status` its owned files first; empty diff = nothing happened. |
| "The builder exited with `success`, so it's done." / "It's been 30 minutes, it must be hung." | `success` only means the turn ended. Ask `dreamcontext builder report`: `unfinished` = it ended with a check in flight or without its report. Resume it once, with the fork's permission flags. |
| "Let each builder run its own tests, more coverage is safer." | Builder check loops were 40% of builder time, and three suites at once turned green tests red on timeouts. Builders write tests and run none; you run ONE `builder test` per wave and the heavy steps once, at the final gate. |
| "The integration suite is red, route it to the implementer." | Check the load first (`dreamcontext builder load`). A timeout red under load is the machine, not the code: record the load line, wait for `quiet` (at most 15 min), re-run. |

## Rationalization table

| If you think… | The truth is… | So… |
|---|---|---|
| "Reviewers will just rubber-stamp, so why iterate?" | Reviewers that rubber-stamp are mis-prompted. Give them a lens and demand a verdict. | Dispatch with distinct lenses; treat NEEDS_WORK as binding. |
| "The validation method doesn't matter much." | It's the entire definition of done. Get it wrong and you ship the wrong thing. | Ask in Phase 0; write it into the task. |
| "Re-implementing after a validation FAIL wastes the work." | Shipping unvalidated work wastes more — it fails in production instead. | Route back to Phase 4, `--resume` the owning implementer, fix the actual failure. |
| "Escalating after the safety valve looks like I failed." | Escalating at the valve is the disciplined outcome. Silently proceeding is the failure. | Escalate with the specific unresolved findings. |
| "Resuming keeps failing, but forking fresh feels wasteful." | A session that keeps producing the same failure is anchored on bad framing. | Re-fork once from the planner; that's the designed escape hatch, not waste. |

## Hard rules

- **Orchestrator never writes production code.** Dispatch builders.
- **Orchestrator is the single writer of the task doc, the dependency map, and the
  session registry.** Sub-agents report back; they never write these directly.
- **Builders (planner, implementers) are CLI sessions**, forked once from the planner
  and resumed per round via `--resume`/`--fork-session`. **Judges (plan-reviewers,
  reviewer, validator) are Agent-tool subagents, always clean and fresh, never forked
  or resumed.**
- **Plan reviewers run in parallel**, in one message, when the tier calls for review.
- **Never skip Phase 0's validation-method question.**
- **`complete` only after Phase 6 PASS** — validation passing with evidence is the
  definition of done; never complete on a hunch, and never before validation.
- **No tick without evidence.** Each ticked criterion has its evidence in the task log: a
  check's output, or for what the owner sees, the screenshots and console output of the
  observed check. The planner is spawned from `goal-live recipe planner-brief`, which makes
  the plan write those criteria down.
- **Tell `reviewer` to run `git diff` itself**; don't paste diffs into prompts.
- **Convergence is by signal, not a fixed round count**, and only Critical/Major findings
  block. New findings → resume;
  repeated → one re-fork → escalate. This is backstopped by an 8-round safety valve
  that protects spend and never defines done.
- **Same file → same lane.** Wave-parallel implementers never share a file.
- **Full code review runs once**, after the last wave — per-wave gates are the
  type-checks + the wave's tests, run once by the orchestrator, never by each builder.
- **The diff picks the Phase 5 review**: `review-router`, then `dreamcontext builder
  review-pick`; one `reviewer`, or the multi-review team for a Full tier, a hot path, or UI
  plus another area. You merge a team's reports but never drop or downgrade a Critical or
  Major.
- **Heavy steps run once, at the final gate** (tests of the whole diff, `build` / `build:cli`,
  integration, `gen:*`, browser; the full suite only at a release cut, detached, its reds rerun by `builder test --failed`), on a quiet machine (`dreamcontext builder load`, bounded
  wait), the build before anything that needs compiled output, and never a second time:
  Phase 6 cites the final gate's run of a step the validation method names. Only a
  `depends on` cell marked with a compiled artifact pulls a build forward.
- **Builders run with `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, from a printed brief
  (`goal-live recipe builder-brief`), on the lineage's one identity (`--model opus --effort
  high`, mechanics rule 3), write their tests and run no checks, and end on `## <TaskId> report`.** `dreamcontext builder report` not
  `reported` = one resume with the fork's flags; a second miss = one `builder test` on its
  files, then re-fork once, then escalate.
- **The plan's `EXECUTION:` line decides**: `lead` = ONE implementer builds the waves in
  order, `fan-out` = one per lane. Lanes are disjoint file groups, no fixed count.
- **Every implementer builds to the code standard** (inside the builder brief). Non-negotiable.
- **Feature goals end with integration wiring.** When the goal ships a new feature/subsystem, the plan and the final wave MUST apply the project's `knowledge/patterns/feature-integration-pattern.md` checklist (skill docs, Entity Router, reference section, sleep docs, sub-agent contracts, skill-pack scan) — a feature the skill doesn't describe is invisible to future sessions.
- **Use the `dreamcontext` skill** throughout — the task doc is the source of truth.

## Relationship to other orchestration surfaces

| Surface | Stage | Relationship |
|---|---|---|
| `goal-skill` (this) | End-to-end build of a goal | Owns the full plan→implement→validate lifecycle. |
| `council` | Decide between options | Use *before* a goal if the approach is contested; goal-skill then executes the decision. |
| `multi-review` | Post-implementation review of a multi-domain diff | Phase 5 runs its team when `builder review-pick` says so (a Full tier, a hot path, or UI plus another area). Its router thresholds also back the tier router above. |
| `reviewer` agent | Final code gate | Phase 5 for a small or one-area diff. |

## Slash command wiring

`/goal-skill` invokes this skill. Natural-language triggers in **When to invoke** also
load it. (Named `goal-skill`, not `goal`, to avoid colliding with the built-in `/goal`
session-goal command.)
