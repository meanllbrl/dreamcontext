# Sleep / Consolidation: full flow

Sleep (RemSleep) folds working-session changes back into the durable brain. Code detects what changed; one agent, the **sleep coordinator**, reviews only what code found. The main agent (or the background runner) runs `sleep start`, dispatches the coordinator, and closes with `sleep done`. The coordinator's review passes themselves are **always** a sub-agent: a sleep request is itself the user requesting it, which satisfies any standing "don't call the Agent tool unless asked" instruction. Never fold the review into the orchestrator's own context because the cycle looks small.

Why one agent: when each specialist owns a disjoint file domain, a fact that touches two domains (a decision that closes a task and changes the core) falls between them, and four agents re-read the same packet. One reviewer holds the whole packet once; the no-stomp guarantee now comes from the per-file lock and the hands-off task list.

## The sleep score

Each finished session scores **0–10** by a weighted sum over four axes (novel tokens, file changes, tool calls, and substance: decisions, task breadth, exchange length); that number still feeds the deep-cycle line and the history, but the sleep score counts sessions, not their debt. Only real work counts: tool calls from actual `tool_use` blocks, token usage once per reply, startup context subtracted, only turns a human typed.

The **sleep score** (`dreamcontext sleep status`, `sleep debt --score`) adds, since the synced review mark:

- **3.24** per session on this Mac since its own last sleep with no live write of its own, **0.85** per session that already wrote one;
- **48.03** per 1,000 brain-diff lines (`core`, `knowledge`, `state`, `theses`, `people`) not in the reviewed commit tree;
- **0.24** per line in the owner-words ledger;
- **25** per periodic check that is due.

The weights are fitted on real sleep intervals of this brain (`eval/memory-bench/d8-weights.json`) and scaled so the default trigger sleeps less often than the old ladder did.

The **review mark** is a `reviewed` event in `core/records.jsonl`, written by `sleep done` with the brain commit the sleep reviewed. The store syncs, so a second Mac scores 0 for what the first Mac's sleep already reviewed. Each weight is a named constant in `src/lib/auto-sleep.ts`. Record events the mark covers are skipped when the packet lists what to review.

**Spawned sessions carry no debt.** Sessions dreamcontext or an orchestrator spawns (Develop and goal-skill builders, automation runs, background sleep, peer and lab runs, `claude -p` run synchronously under a session) are recorded with a `spawn` marker, add nothing, get no auto-bookmarks and no sleep line. The orchestrator's own session carries the run's weight; the builders' work still reaches the cycle through their `task_slugs`, the task log and git.

### Background sleep (on by default)

When the score reaches this Mac's trigger (**100** by default; Settings › Sleep "Sleep when the score reaches", or `dreamcontext sleep auto on --trigger <n>`), the Stop hook starts a detached headless sleep. The setting is **machine-local** (`.brain-local.json`): no setting means on; an unreadable one counts as off until it is written again; `sleep auto off` (or the Settings switch) always writes `{enabled: false}`. A legacy trigger name reads as its number (`must-sleep` 100, `sleepy` 67).

Agents never offer, recommend or demand a sleep. The hooks say one line only when background sleep is off on this Mac ("Auto-sleep is off on this machine; last sleep N days ago."). A user who asks for a sleep gets one, cooldown or not.

The bar and the Sleep page show the score against the trigger, with bands at 40%, 67% and 100% of it. **Cooldown:** for 3 hours after a sleep the background runner does not start another unless the score reaches twice the trigger. **Depth is not level**: destructive knowledge ops (merge-with-delete, summarize-and-replace, archive) are authorized only on a deep cycle, which starts at debt **90** (1.5× the session-debt Must Sleep) or with `--deep`.

`dreamcontext sleep auto status` shows the setting, the score and any running job; `sleep auto cancel` stops one (it asks first). Pass `--by human` when you create a task by hand on a Mac that sleeps in the background, so it does not count against the cycle's filing cap.

For a decision with no file change: `dreamcontext sleep add <score> "<reason>"`.

## No questions, ever (D11)

A sleep runs with nobody to answer. Everything that used to be a question is now one of:

| Used to be | Now |
|---|---|
| Tasks ready to close held for the owner, `in_review "confirm close"` | Closed with evidence, or one owner alert listing them |
| Rules "waiting for his word" | Sleep decides: two occasions or an explicit phrase is learned, with an undo in the report; older held rules become one open `alert:held-rules` alert |
| A thesis gap "the user resolves next session" | An owner alert |
| A file two people changed at the same place (a held file) | This sleep joins both versions; the changelog names the file. Nobody is asked |
| Feature links left for a person | The coordinator runs the safe heal; the rest is an alert |
| A required custom field with no evidence | Left empty, plus an alert |

An alert is a record (`kind: alert`) with an addressee: the owner; with no roster, the owner of every interactive session; with a roster and no single owner, the person whose session ran the sleep, else any agent (the report says which). Alerts written by sleep belong to a purpose (`alert:held-closes`, `alert:held-rules`, `alert:ready-to-close`, `alert:note:<text>`, `alert:check:<check id>:<window start>`), and the id is derived from the brain, so two Macs write one. While one alert of a purpose is open, a new list updates it instead of adding another. After the person answers, a later occasion gets a new alert: a held list only when it has something new, a check once per window (an `each` check once per sleep). Only the person answers an alert (`memory resolve`); sleep never closes one.

## The checklist (D9)

A check is something a sleep looks at every so often: a `check` record (`dreamcontext sleep check add "<what>" --every 3d`, `each` for every sleep) or a thesis with `every:` in its frontmatter. `sleep check list` shows them and which are due; `sleep check remove <id>` takes one off. Due items are in the packet; the coordinator runs them and returns `--checked <id>` (held) or `--checked "<id>::<what it found>"` (one alert for this period). `sleep done` writes a `checked` event (a thesis gets `lastCheckedAt`).

## The flow

1. **Tell the user** you are consolidating.
2. **`dreamcontext sleep start`** pins the epoch, runs the code steps (migrations, the taxonomy rewrites, pictures), and writes the **packet**: `_dream_context/tmp/sleep/packet.md` (live records since the mark, pairs the fold settled, near twins, superseded bullets, open alerts, checks due, "built, not written" repos, **held files** (what two people changed at the same place, each with a draft to finish), sessions OLDEST → NEWEST with the owner's turns (the `sort_by(.stopped_at)` order: later sessions override earlier ones), git, flags, filing rules, the Facts that switch sections off) and `board.md` (the open board, ready to close, stale). A session that wrote its own records shows its last reply only. `--json` prints `mode: "coordinator"`, the packet paths and `due[]`. It prints the coordinator's model: pass exactly that `model` on the Agent call. Add `--deep` only to authorize destructive knowledge ops.
3. **Dispatch exactly one sub-agent, `sleep-coordinator`**, with both packet paths, the model, the memory-tagging run id and any hands-off tasks. It may hand one oversized item (a PRD rewrite) to one more sub-agent. Its sections: Records, Tasks, State, Product, Learning, Checks (contract: `agents/sleep-coordinator.md`; why each rule exists: [sleep-specialists.md](sleep-specialists.md); fact-switched sections: [sleep-conditional.md](sleep-conditional.md)).
4. **`dreamcontext sleep done "<summary>"`** with the lines the coordinator returned: `--checked <id>` (repeatable), `--alert "<text>"` (a person must decide), `--agent-alert "<text>"` (any agent may fix). It clears pre-epoch state, writes the history entry, the checked events, the alerts and the **review mark**, then runs the tail: roadmap refresh, feature-link audit, PRD compaction, `mk rem-sleep`, the council count, the task sync in a background child (**Brain sync also fires here**: with a shared brain repo it runs first in that child; what two people changed at the same place is held for the next sleep, see [brain-sync.md](brain-sync.md)), the embedding refresh. It names the Macs that slept today and says when the coordinator's text or model changed since the last sleep. Flags and ask counts the coordinator recorded (`sleep flag add|none`, `sleep asks set criterion=a,subtask=b,task=c,unplaced=d` from its `Owner asks:` line) are read here; a flag at 3 consecutive cycles escalates (a `task-candidate:` flag never does). Every slow step shares a 90 s budget and is named when skipped. Run it plainly, never through `| tail`.
5. **Report** what `sleep done` printed: the learned rules with their undo, alerts raised, slipping objectives, escalations.

`sleep done` refuses only one thing: private automation output folded into synced knowledge, until `--ack-private-derivation` (see Automations).

## What the coordinator owns

| Section | Owns | Notes |
|---|---|---|
| Records | `core/records.jsonl` through `memory write` | Settles pairs and twins, removes superseded prose bullets, writes records for built-not-written work. |
| Tasks | Task files (`state/*.md`) | Reconciles bodies to truth, places every owner ask, files only big work with direct evidence, defers the rest as `task-candidate:` flags. Never overwrites a non-empty `objectives:` list. |
| State | Core identity (soul, memory, core 3–6), **`people/people.json` + `people/*.md`**, CHANGELOG, RELEASES | ~4,000 chars and ~150 lines per core file and per person file (`dreamcontext doctor` reports both); a person's preferences go in `people/<slug>.md`; **a person file is never deleted**. |
| Product | Knowledge files, feature PRDs, pattern lifecycle | Extends before creating. **The owner's rules are learned through `dreamcontext learn` only**: text that says the opposite is flagged with `--supersedes`, never rewritten, and a pattern file is never rewritten to hold a rule. |
| Learning, Checks | Theses (`theses/*.md`), the checklist | Re-tests due theses; runs due checks and returns `--checked` lines. |

**Consolidation discipline:** prefer *updating/extending* an existing entity over creating a new one. Duplicate tasks and fragmented near-duplicate knowledge are the top failure modes; genuinely separate concerns still get their own task or file.

## Automations: sleep reads their output, but never runs or owns them

1. **Sleep never EXECUTES an automation.** No sleep agent spawns a run or ticks the dispatcher, for the same reasons sleep never runs `lab sync`: credentials, latency and non-determinism have no place in an unattended pass.
2. **Sleep never OWNS an automation's files, or an agent's.** No sleep agent creates, edits, or retires `_dream_context/automations/*.md`, `_dream_context/agents/*.md` (an agent's prompt, pattern and approval are the owner's, on the AI Team page), its cache, **its human-in-the-loop questions (`automations/hitl/<slug>/*.json`)**, the machine-local registry, or the dispatcher plist. A Telegram bot binding (`~/.dreamcontext/telegram/**`) and a session binding (`~/.dreamcontext/automations/<slug>.sessions.json`) live outside the brain, and sleep never reads or touches either.
3. **Sleep DOES read an automation's output and distil it**, in the coordinator's Product section: bounded, skip-by-default, folded into the right knowledge file, never into the automation's own artifacts.

**The consumption boundary.** Only output written since `outputs_consumed_at` (falling back to `last_consolidated_at`) is read; `sleep done` moves it when the coordinator ran or nothing was pending. A brain that never completed a cycle has a null boundary, which means **consume nothing** on that first cycle. Nothing is lost: the next `sleep done` stamps the boundary.

**Private automations still feed the local brain.** An automation's `shared` flag (see [automations.md](automations.md)) controls what leaves this machine; knowledge files are synced regardless of any automation's sharing flag, so folding private output into one republishes it. The coordinator records that provenance, and `sleep done` refuses to finish until `--ack-private-derivation`. There is deliberately no shorter alias for that flag and no way to discard the disclosure without acknowledging it.

A due automation checks the sleep lock (`inspectSleepLock`) and defers to the next tick rather than racing a sleep. A blocked or failed automation, or an agent that needs approval, is surfaced in the session snapshot for a person, never fixed by sleep.

**Apps: sleep writes the lessons, never the data.** What an app learned reaches the Product section, which writes `knowledge/apps/<slug>.md`. Sleep never moves, edits or summarizes an app's data.

**Peer mail is not sleep's.** `state/.peer-mail/` is correspondence between projects, not a digest: the coordinator never drains, consolidates or deletes it.

## Epoch safety

`sleep start` pins a timestamp epoch; `sleep done` clears only sessions, changes and bookmarks from before it, so sessions that finish during the cycle wait for the next one. Always `sleep start` before dispatching and `sleep done` after.

## Commands

```bash
dreamcontext sleep status                 # score, its parts, the trigger, sessions
dreamcontext sleep start [--deep] [--json]
dreamcontext sleep done "<summary>" [--checked <id>]... [--alert "<text>"]... [--agent-alert "<text>"]...
dreamcontext sleep check add "<what>" --every 3d | list [--due] | remove <id>
dreamcontext sleep auto on [--trigger <n>] | off | status | cancel
dreamcontext sleep add <score> "<why>"    # manual debt for non-file work
dreamcontext sleep debt [--score]
dreamcontext sleep history [-n N]
```
