# Memory bench results

Written by `bench score` at 2026-12-15T19:44:10.059Z. Aggregate numbers only; cases, labels, runs and every text live in the private store (see README). Sides: old = the installed 0.50.3 build (5504c9d358), base = c9b768f3d (D15), new = fec37df599 (`bench add new --tree <commit>`). Two brains, shown as A and B; each cell reads A · B.

Every cell pools the agent kinds of its runs. Suite: quick for C1, C6 and C7 on brain A; full (every set as the three agent kinds) for C2, C3, C5, C7 on brain B and C8. A value is the mean of up to 4 runs; band = the spread of the two half-means; a cell over its tolerance (±2 points; C1 ±0.12 on 0-6; C6 ±0.02 pairs per context) after 4 runs is "not resolvable" and gets no verdict. Base was measured on quick only (q), with one C1 sample set.

## The eight rows

| # | Criterion | suite | old | base | new | band old / new | known-bad on old (arm) | margin | test valid? | verdict new vs old |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Big picture, zero tools (gold points, min over surfaces, 0-6) | quick · quick | (1.74) · (1.63) | 1.92 · 2.13 | 2.09 · (1.65) | 0.13/0.05 · 0.71/0.37 | 0.73 · 0.47 (core-blank) | known-bad ≤ 2/6 and ≥ 1 under old | caught · caught | not resolvable (band 0.13) · not resolvable (band 0.71) |
| 2 | Key question answerable from injection | full · full | 14.05 · (36.8) | 15.33q · 35.9q | (12.75) · (34.15) | 1.9/3.6 · 2.7/5.4 | 2.65 · 1.6 (titles-only) | drops ≥ 15 pts | caught (floor rule) · caught | not resolvable (band 3.6) · not resolvable (band 5.4) |
| 3 | Needed-record recall | full · full | 36.55 · 52.88 | 37.5q · 51.58q | 37.5 · 52.68 | 0/1.9 · 0.65/0.65 | 3.8 · 6.9 (random) | drops ≥ 15 pts | caught · caught | same · same |
| 4 | Learnables retrievable by next message | new-only | n/a | n/a | 96 · 92 | — | 0→100% · 0→100% (no-twin-check, twins door→arm) | twins ≥ 30% | caught · caught | meets ≥ 80% · meets ≥ 80% (old has no write door) |
| 5 | Stale-served rate | full · full | 8.48 · 17.4 | 10.25q · 15.68q | 6.25 · 17.75 | 0.85/0.5 · 0.3/1.7 | 30.4 · 39 (strip-supersede) | stale ≥ 2× | caught · caught | better · same |
| 6 | Duplicate pairs per delivered context | quick · quick | 0 · 0 | 0 · 0 | 0 · 0 | 0/0 · 0/0 | 9/10 · 10/10 (plant-twins) | ≥ 8/10 planted found | caught · caught | same · same |
| 7 | Contexts holding two values of one fact | quick · full | 2.25 · 5.23 | 3.15 · 3.4q | 1.8 · 4.25 | 0.9/1.8 · 0.25/0.5 | 14.3 · 18.6 (plant-older-copy) | conflict share rises | caught · caught | same · same |
| 8 | Decision lineage items delivered | full · full | 21.33 · 32.3 | 25q · 36.45q | 24.5 · (33.5) | 0.05/1.7 · 0.7/2.4 | 1.3 · 0.7 (strip-chain) | score halves | caught · caught | better · not resolvable (band 2.4) |

A value in brackets is a cell over its tolerance (shown, not scored). q = base on quick, not the cell's suite. Known-bad: the arm's value on old in the cell's suite against old's mean; "blind" = the arm cannot be told from old by the stated margin.

## Cells (items, runs, band)

| # | brain | suite | items | old runs | old band | new runs | new band | old | new |
|---|---|---|---|---|---|---|---|---|---|
| 1 | A | quick | 6 q x 4 surfaces | 1.92/1.68/1.77/1.57 | 0.13 | 1.92/2.31/2.1/2.03 | 0.05 | not resolvable | ok |
| 1 | B | quick | 6 q x 4 surfaces | 2.13/1.84/1.36/1.18 | 0.71 | 1.27/1.67/2/1.67 | 0.37 | not resolvable | not resolvable |
| 2 | A | full | 105 | 18.6/11.4/16.7/9.5 | 1.9 | 16.7/12.4/9/12.9 | 3.6 | ok | not resolvable |
| 2 | B | full | 93 | 41.9/34.4/39.2/31.7 | 2.7 | 32.8/30.1/42.5/31.2 | 5.4 | not resolvable | not resolvable |
| 3 | A | full | 78 | 37.2/35.9/35.9/37.2 | 0 | 37.2/39.7/35.9/37.2 | 1.9 | ok | ok |
| 3 | B | full | 231 | 53.2/53.2/53.2/51.9 | 0.65 | 51.9/54.1/53.2/51.5 | 0.65 | ok | ok |
| 5 | A | full | 168 | 10.1/6/10.1/7.7 | 0.85 | 6/6.5 | 0.5 | ok | ok |
| 5 | B | full | 177 | 14.7/19.8/19.8/15.3 | 0.3 | 16.9/18.6 | 1.7 | ok | ok |
| 6 | A | quick | 56 | 0/0/0/0 | 0 | 0/0/0/0 | 0 | ok | ok |
| 6 | B | quick | 59 | 0/0/0.01/0 | 0 | 0/0/0/0 | 0 | ok | ok |
| 7 | A | quick | 56 | 1.8/1.8/1.8/3.6 | 0.9 | 1.8/3.6/0/1.8 | 1.8 | ok | ok |
| 7 | B | full | 177 | 5.1/5.1/7.3/3.4 | 0.25 | 4/4.5 | 0.5 | ok | ok |
| 8 | A | full | 75 | 18.7/24/21.3/21.3 | 0.05 | 26/21.3/26.7/24 | 1.7 | ok | ok |
| 8 | B | full | 72 | 33.3/30.6/30.6/34.7 | 0.7 | 31.3/33.3/31.9/37.5 | 2.4 | ok | not resolvable |

C1 runs carry their own Haiku samples (sample sets 1-4, 3 samples per text each): the session-start text is byte-identical across runs (pinned clock), so the C1 band is the answerer's own noise.

## Beside the rows (quick, mean of the complete runs, A · B)

| measure | old | base | new |
|---|---|---|---|
| tokens per message (whole injection) | 1783 · 1235.5 | 1779 · 1244.75 | 1753.5 · 1218 |
| recall tokens per message | 134.5 · 205.25 | 131 · 209 | 129 · 198.5 |
| useful share of delivered files (%) | 74.13 · 92.05 | 73.6 · 91.1 | 73.05 · 92.45 |
| useless files per message | 0.39 · 0.16 | 0.4 · 0.19 | 0.39 · 0.14 |
| session-start tokens (Super, Claude) | 6097 · 6223 | 6097 · 6223 | 6063 · 6060 |
| session-start tokens (Codex) | 6112 · 6250 | 6112 · 6250 | 6077 · 6085 |
| hook p50 (ms, 8 parallel turns per brain) | 7907.5 · 8867.25 | 8114.5 · 9084.25 | 8689.5 · 9659 |

## Both brains pooled (information; not a verdict cell)

| # | suite | old runs | old band | new runs | new band |
|---|---|---|---|---|---|
| 2 | full | 29.5/22.2/27.3/19.9 | 2.25 | 24.2/20.7/24.7/21.5 | 0.65 |
| 3 | full | 49.2/48.9/48.9/48.2 | 0.5 | 48.2/50.5/48.9/47.9 | 0.95 |
| 5 | full | 12.5/13/15.1/11.6 | 0.6 | 11.6/12.8 | 1.2 |
| 7 | full | 3.2/3.5/4.9/2.3 | 0.25 | 2.3/2.6 | 0.3 |
| 8 | full | 25.9/27.2/25.9/27.9 | 0.35 | 28.6/27.2/29.3/30.6 | 2.05 |

## Known-bad arms (on old)

- 1 `core-blank` (quick · quick): A old 1.74 -> 0.73 (caught); B old 1.63 -> 0.47 (caught). Margin: known-bad ≤ 2/6 and ≥ 1 under old.
- 2 `titles-only` (full · full): A old 14.05 -> 2.65 (caught (floor rule)); B old 36.8 -> 1.6 (caught). Margin: drops ≥ 15 pts.
- 3 `random` (full · full): A old 36.55 -> 3.8 (caught); B old 52.88 -> 6.9 (caught). Margin: drops ≥ 15 pts.
- 5 `strip-supersede` (full · full): A old 8.48 -> 30.4 (caught); B old 17.4 -> 39 (caught). Margin: stale ≥ 2×.
- 7 `plant-older-copy` (quick · full): A old 2.25 -> 14.3 (caught); B old 5.23 -> 18.6 (caught). Margin: conflict share rises.
- 8 `strip-chain` (full · full): A old 21.33 -> 1.3 (caught); B old 32.3 -> 0.7 (caught). Margin: score halves.
- 6 `plant-twins`: A 9/10 found; B 10/10 found. Index duplicate pairs (labelled, projected): old A 3 of 266, B 0 of 338; base A 3 of 266, B 0 of 338; new A 3 of 266, B 0 of 338.
- Recipes (bench side only, never a product flag) are in <store>/cases/known-bad.json; core-blank, strip-supersede and strip-chain were made stronger in round 3. The C2 floor rule (round 0, unchanged): where old itself is under 20, a 15-point drop is impossible, so the arm counts as caught at a quarter of old or less.

## Cost and minutes per suite run (criterion 16: quick ≤ 5 min and ≤ $3; full ≤ 30 min and ≤ $15)

| run | sets | minutes | bench $ | within? |
|---|---|---|---|---|
| new-full-plain-r1 | real,negative,lineage | 13.88 | 4.37 | yes |
| new-full-plain-r2 | real,negative,lineage | 13.13 | 1.63 | yes |
| new-full-plain-r3 | real,lineage | 4.77 | 0.83 | partial run |
| new-full-plain-r4 | real,lineage | 4.66 | 0.81 | partial run |
| new-quick-plain-r1 | real,negative,lineage | 3.09 | 1.68 | yes |
| new-quick-plain-r2 | real,negative,lineage | 3.47 | 0.96 | yes |
| new-quick-plain-r3 | negative | 1.89 | 0.63 | partial run |
| new-quick-plain-r4 | negative | 1.94 | 0.57 | partial run |
| old-full-plain-r1 | real,negative,lineage | 12.06 | 2.74 | yes |
| old-full-plain-r2 | real,negative,lineage | 11.97 | 1.64 | yes |
| old-full-plain-r3 | real,negative,lineage | 11.79 | 1.97 | yes |
| old-full-plain-r4 | real,negative,lineage | 10.8 | 1.65 | yes |
| old-quick-plain-r1 | real,negative,lineage | 3.09 | — (graded before spend tags) | minutes yes |
| old-quick-plain-r2 | real,negative,lineage | 2.93 | — (graded before spend tags) | minutes yes |
| old-quick-plain-r3 | real,negative,lineage | 2.91 | — (graded before spend tags) | minutes yes |
| old-quick-plain-r4 | real,negative,lineage | 3.04 | — (graded before spend tags) | minutes yes |

Bench $ = the bench's own model calls for that run (zero-tool answers + grading; API-equivalent USD of the subscription); the product's own in-hook Haiku is not in it. A full run is made one brain at a time (two calls; minutes add up). Total bench spend over the whole build: mine $4.16, run $0.99, grade $56.02; $61.17.

## New-only rows (criteria 4, 9-12, 14) on side new

- fail · 4b · A · placement correct (new, confirm on repeat, supersede) = 77.5 (target >= 90%)
- pass · 4a · A · learnable retrievable by the next message = 96 (target >= 80% (old: present by the frozen snapshot))
- pass · 4c · A · tokens per stored item (call + output; the instruction line share is added by RESULTS) = 81
- pass · 4-arm · A · no-twin-check: twins on repeat items (door vs arm) = {"door":0,"arm":100} (target arm >= 30%, door below)
- pass · 10 · A · a 3-day item runs once across 10 sleeps in one day = 1 (target 1)
- pass · 10 · A · `checked` from two Macs keeps the later time; the other Mac does not re-run it = {"stillDue":false}
- pass · 11 · A · stays open after a child start = {"childSaw":true}
- pass · 11 · A · the owner's interactive session sees it
- pass · 11 · A · a teammate neither sees nor resolves it = {"saw":false,"resolveCode":1}
- pass · 11 · A · resolving records the answering session = {"code":0}
- pass · 12 · A · the same fact written on two clones folds to one live record = {"live":1,"conflicts":0}
- pass · 12 · A · one record superseded on two clones folds to one live record
- pass · 9 · A · detection replay: the packet holds the seeded items = {"twins":5,"misses":5,"stale":5,"due":2,"notDueSkipped":1,"recall":100,"nearTwinPairs":1} (target >= 90% (nearTwinPairs: of the 5 seeded pairs, how many the packet pre-pairs))
- n/a · 9 · A · coordinator run (tokens, minutes, seeded classes)
- pass · 4b · B · placement correct (new, confirm on repeat, supersede) = 95 (target >= 90%)
- pass · 4a · B · learnable retrievable by the next message = 92 (target >= 80% (old: present by the frozen snapshot))
- pass · 4c · B · tokens per stored item (call + output; the instruction line share is added by RESULTS) = 79
- pass · 4-arm · B · no-twin-check: twins on repeat items (door vs arm) = {"door":0,"arm":100} (target arm >= 30%, door below)
- pass · 10 · B · a 3-day item runs once across 10 sleeps in one day = 1 (target 1)
- pass · 10 · B · `checked` from two Macs keeps the later time; the other Mac does not re-run it = {"stillDue":false}
- pass · 11 · B · stays open after a child start = {"childSaw":true}
- pass · 11 · B · the owner's interactive session sees it
- pass · 11 · B · a teammate neither sees nor resolves it = {"saw":false,"resolveCode":1}
- pass · 11 · B · resolving records the answering session = {"code":0}
- pass · 12 · B · the same fact written on two clones folds to one live record = {"live":1,"conflicts":0}
- pass · 12 · B · one record superseded on two clones folds to one live record
- pass · 9 · B · detection replay: the packet holds the seeded items = {"twins":5,"misses":5,"stale":5,"due":2,"notDueSkipped":1,"recall":100,"nearTwinPairs":3} (target >= 90% (nearTwinPairs: of the 5 seeded pairs, how many the packet pre-pairs))
- n/a · 9 · B · coordinator run (tokens, minutes, seeded classes)

Row 9 coordinator run and row 14 need `--agent` (real Opus sleeps on the copies); not run in round 3.

## The 76 -> 68 replay diff (the earlier rule-layer measurement)

- Useful share (grade 1-2): Super 76.1% -> 68.2%, child 76% -> 66%; files per message Super 1.2 -> 2.1.
- Entered after the memory-record migration (Super): 55 files (task 37, feature 12, core 2, personal 1, task asset 1, whiteboard 1, knowledge 1); by grade 0: 22, 1: 29, 2: 4.
- 26 of them are sibling task files of a topic the turn already had (11 graded useless). Useless entries by type: task 16, feature 2, personal 1, task asset 1, whiteboard 1, knowledge 1.
- Left (Super): 16 (task 13, feature 2, whiteboard 1); child entered 30, left 33.

## D8 sleep-score weights (d8-weights.json)

Trigger 100. Weights: sessionNoWrite 3.24, sessionWithWrite 0.85, ownerWordsLine 0.24, brainDiffKLines 48.03, dueCheck 25. Fit on 46 real sleep intervals (one brain, 14 days), scaled ×0.8. Replay: 33 sleeps vs today's 46; no day above today.

## Sleep control (the last 10 real sleeps per brain)

- A: median 11199283.5 tokens, 5.52 min wall, 3 sub-agents; task changelog lines 21.2 per sleep.
- B: median 10453798 tokens, 7.32 min wall, 3 sub-agents; task changelog lines 16.8 per sleep.

Clock pin: every run pins the side's clock to the snapshot's moment (a bench-side Date shim, never a product flag), so time-dependent product text reads the same on every run.


## Latency, cost and complexity (owner, 15 Dec)

Computed from the runs above by `node eval/memory-bench/extra-rows.mjs <worktree> 5504c9d358 c9b768f3d HEAD <suite>`; no extra run. What the runs do not record reads "ölçülmedi". Sleep tokens and USD per sleep: old = the sleep control above (median of the last 10 real sleeps); new = ölçülmedi (the coordinator sleep needs `--agent`, not run). Write-door calls per stored item: new 1 (`memory write`); old ölçülmedi (old has no live write; items were stored only by sleep).

### full

Suite: full (runs per side: old 4, base 0, new 4). Each cell reads A · B. Hook times are measured with 8 turns in parallel, so they are higher than one turn alone; compare old and new, not the absolute value.

| Beside the eight rows | old | base | new |
|---|---|---|---|
| **Latency** | | | |
| hook p50 per message (ms) | 6814 · 7396 | ölçülmedi · ölçülmedi | 7451 · 7898 |
| hook p95 per message (ms) | 10352 · 10287 | ölçülmedi · ölçülmedi | 12306 · 12441 |
| session start (ms, Super, Claude) | 2844 · 3015 | ölçülmedi · ölçülmedi | 2798 · 2759 |
| **Cost** | | | |
| injection tokens per message | 1647 · 1451 | ölçülmedi · ölçülmedi | 1620 · 1448 |
| session-start tokens (Super, Claude) | 6097 · 6223 | ölçülmedi · ölçülmedi | 6063 · 6060 |
| in-hook Haiku calls per message | 0.67 · 0.66 | ölçülmedi · ölçülmedi | 0.87 · 0.87 |
| in-hook Haiku USD per message | ölçülmedi · ölçülmedi | ölçülmedi · ölçülmedi | ölçülmedi · ölçülmedi |
| **Complexity** | | | |
| memory + sleep instruction texts (tokens, chars/4) | 55774 (9 files) | 55011 (9 files) | 31922 (6 files) |
| memory + sleep instruction texts (lines) | 2201 | 2171 | 1125 |
| changed code lines vs old (src + dashboard/src) | 0 | 18 files changed, 57 insertions(+), 552 deletions(-) | 73 files changed, 4371 insertions(+), 1861 deletions(-) |

### quick

Suite: quick (runs per side: old 4, base 4, new 4). Each cell reads A · B. Hook times are measured with 8 turns in parallel, so they are higher than one turn alone; compare old and new, not the absolute value.

| Beside the eight rows | old | base | new |
|---|---|---|---|
| **Latency** | | | |
| hook p50 per message (ms) | 7906 · 8915 | 8107 · 9059 | 8128 · 9185 |
| hook p95 per message (ms) | 12342 · 15951 | 12655 · 15197 | 15585 · 15836 |
| session start (ms, Super, Claude) | 2983 · 3129 | 2997 · 3172 | 2667 · 2743 |
| **Cost** | | | |
| injection tokens per message | 1922 · 1361 | 1921 · 1363 | 1929 · 1369 |
| session-start tokens (Super, Claude) | 6097 · 6223 | 6097 · 6223 | 6063 · 6060 |
| in-hook Haiku calls per message | 1.00 · 1.00 | 1.00 · 1.00 | 1.00 · 1.00 |
| in-hook Haiku USD per message | ölçülmedi · ölçülmedi | ölçülmedi · ölçülmedi | ölçülmedi · ölçülmedi |
| **Complexity** | | | |
| memory + sleep instruction texts (tokens, chars/4) | 55774 (9 files) | 55011 (9 files) | 31922 (6 files) |
| memory + sleep instruction texts (lines) | 2201 | 2171 | 1125 |
| changed code lines vs old (src + dashboard/src) | 0 | 18 files changed, 57 insertions(+), 552 deletions(-) | 73 files changed, 4371 insertions(+), 1861 deletions(-) |
