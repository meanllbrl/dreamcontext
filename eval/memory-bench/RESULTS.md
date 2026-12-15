# Memory bench results

Written by `bench score` at 2026-12-15T16:02:01.796Z. Aggregate numbers only; cases, labels, runs and every text live in the private store (see README). Sides: old = the installed 0.50.3 build (5504c9d358), base = c9b768f3d (D15), new = added by `bench add new --tree <commit>`. Two brains, shown as A and B; each cell reads A · B. A side's value is the mean of its quick runs (4 old, 4 base).

## The eight rows

| # | Criterion | old | base | new | known-bad on old (arm) | margin | test valid? | verdict new vs old |
|---|---|---|---|---|---|---|---|---|
| 1 | Big picture, zero tools (gold points, min over surfaces, 0-6) | 1.92 · 2.13 | 1.92 · 2.13 | — · — | 1.24 · 1.11 (core-headings) | known-bad ≤ 2/6 and ≥ 1 under old | missed · caught | pending (side new not run) |
| 2 | Key question answerable from injection | 19.27* · 35.48* | 15.33* · 35.9* | — · — | 2.9 · 1.6 (titles-only) | drops ≥ 15 pts | caught · caught; old band 0.05 · 3.25 | pending (side new not run) |
| 3 | Needed-record recall | 39.6* · 66.1 | 40.63* · 67.38 | — · — | 16.7 · 8.5 (random) | drops ≥ 15 pts | caught · caught; old band 0 · 3.4 | pending (side new not run) |
| 4 | Learnables retrievable by next message | — | — | — | needs side new (no-twin-check) | twins ≥ 30% | pending | pending (side new not run) |
| 5 | Stale-served rate | 9.35 · 15.25 | 10.25 · 15.68 | — · — | 26.8 · 18.6 (strip-supersede) | stale ≥ 2× | caught · missed; old band 5.4 · 8.4 | pending (side new not run) |
| 6 | Duplicate pairs per delivered context | 0 · 0 | 0 · 0 | — · — | 9/10 · 10/10 (plant-twins) | ≥ 8/10 planted found | caught · caught | pending (side new not run) |
| 7 | Contexts holding two values of one fact | 2.25 · 4.25 | 3.15 · 3.4 | — · — | 14.3 · 18.6 (plant-older-copy) | conflict share rises | caught · caught; old band 1.8 · 5.1 | pending (side new not run) |
| 8 | Decision lineage items delivered | 20* · 30.2* | 25* · 36.45* | — · — | 6 · 27.1 (strip-chain) | score halves | caught · missed; old band 8 · 4.2 | pending (side new not run) |

\* pooled cell: scored and banded as the mean of two runs (see "Pooled cells"). Criterion 4 (learning) and the sleep rows (9-12, 14) run on side new only.

## Pooled cells

Every cell pools the agent kinds its run holds. Plan rule: a cell with < 20 labelled items is scored as the mean of two runs. Also applied where one item outweighs the ±2 band (< 50 items), since one run cannot resolve 2 points there. The band of a pooled cell is the spread of its pair means (r1+r2, r3+r4). Known-bad margins are unchanged; a pooled arm is compared with each old pair mean.

| Criterion | brain | items | why pooled | old runs | old pair means | old band | base runs | base pair means | base band | within ±2? |
|---|---|---|---|---|---|---|---|---|---|---|
| 2 Key question answerable from injection | A | 35 | 1 item = 2.86 pts | 21.4/17.1/18.6/20 | 19.25/19.3 | 0.05 | 17.1/15.7/17.1/11.4 | 16.4/14.25 | 2.15 | no |
| 2 Key question answerable from injection | B | 31 | 1 item = 3.23 pts | 38.7/29/35.5/38.7 | 33.85/37.1 | 3.25 | 29/35.5/46.8/32.3 | 32.25/39.55 | 7.3 | no |
| 3 Needed-record recall | A | 24 | 1 item = 4.17 pts | 41.7/37.5/41.7/37.5 | 39.6/39.6 | 0 | 45.8/37.5/37.5/41.7 | 41.65/39.6 | 2.05 | no |
| 8 Decision lineage items delivered | A | 25 | 1 item = 4 pts | 18/14/20/28 | 16/24 | 8 | 24/24/28/24 | 24/26 | 2 | no |
| 8 Decision lineage items delivered | B | 24 | 1 item = 4.17 pts | 33.3/31.3/22.9/33.3 | 32.3/28.1 | 4.2 | 33.3/37.5/41.7/33.3 | 35.4/37.5 | 2.1 | no |
| 8 Decision lineage items delivered | both | 49 | 1 item = 2.04 pts | 25.5/22.4/21.4/30.6 | 23.95/26 | 2.05 | 28.6/30.6/34.7/28.6 | 29.6/31.65 | 2.05 | no |

Clock pin: every run pins the side's clock to the snapshot's moment (a bench-side Date shim, never a product flag). Without it a per-turn sleep-cooldown line changed with wall time and split the runs into two regimes (cooldown vs sleep directive), a shift that would also bias a side run later. With the pin the session-start texts are byte-identical across runs; what still varies run to run is the product's own Haiku shortlist, and at quick size that noise keeps the cells marked "no" outside ±2 even on pair means.

## Control numbers (old and base, quick, both brains)

| Criterion | brain | items | old runs | old band | base runs | base band | within ±2? |
|---|---|---|---|---|---|---|---|
| 1 Big picture, zero tools | A | — | 1.92/1.92/1.92/1.92 | 0 | 1.92/1.92/1.92/1.92 | 0 | yes |
| 1 Big picture, zero tools | B | — | 2.13/2.13/2.13/2.13 | 0 | 2.13/2.13/2.13/2.13 | 0 | yes |
| 1 Big picture, zero tools | both | — | 1.92/1.92/1.92/1.92 | 0 | 1.92/1.92/1.92/1.92 | 0 | yes |
| 2 Key question answerable from injection | A | 35 | 21.4/17.1/18.6/20 | 0.05* | 17.1/15.7/17.1/11.4 | 2.15* | no |
| 2 Key question answerable from injection | B | 31 | 38.7/29/35.5/38.7 | 3.25* | 29/35.5/46.8/32.3 | 7.3* | no |
| 2 Key question answerable from injection | both | 66 | 29.5/22.7/26.5/28.8 | 6.8 | 22.7/25/31.1/21.2 | 9.9 | no |
| 3 Needed-record recall | A | 24 | 41.7/37.5/41.7/37.5 | 0* | 45.8/37.5/37.5/41.7 | 2.05* | no |
| 3 Needed-record recall | B | 59 | 66.1/66.1/64.4/67.8 | 3.4 | 67.8/67.8/66.1/67.8 | 1.7 | no |
| 3 Needed-record recall | both | 83 | 59/57.8/57.8/59 | 1.2 | 61.4/59/57.8/60.2 | 3.6 | no |
| 5 Stale-served rate | A | 56 | 7.1/8.9/12.5/8.9 | 5.4 | 7.1/12.5/8.9/12.5 | 5.4 | no |
| 5 Stale-served rate | B | 59 | 10.2/18.6/15.3/16.9 | 8.4 | 15.3/13.6/16.9/16.9 | 3.3 | no |
| 5 Stale-served rate | both | 115 | 8.7/13.9/13.9/13 | 5.2 | 11.3/13/13/14.8 | 3.5 | no |
| 6 Duplicate pairs per delivered context | A | 56 | 0/0/0/0 | 0 | 0/0/0/0 | 0 | yes |
| 6 Duplicate pairs per delivered context | B | 59 | 0/0/0.01/0 | 0.01 | 0/0/0/0 | 0 | yes |
| 6 Duplicate pairs per delivered context | both | 115 | 0/0/0/0 | 0 | 0/0/0/0 | 0 | yes |
| 7 Contexts holding two values of one fact | A | 56 | 1.8/1.8/1.8/3.6 | 1.8 | 3.6/3.6/1.8/3.6 | 1.8 | yes |
| 7 Contexts holding two values of one fact | B | 59 | 1.7/5.1/3.4/6.8 | 5.1 | 5.1/3.4/1.7/3.4 | 3.4 | no |
| 7 Contexts holding two values of one fact | both | 115 | 1.7/3.5/2.6/5.2 | 3.5 | 4.3/3.5/1.7/3.5 | 2.6 | no |
| 8 Decision lineage items delivered | A | 25 | 18/14/20/28 | 8* | 24/24/28/24 | 2* | no |
| 8 Decision lineage items delivered | B | 24 | 33.3/31.3/22.9/33.3 | 4.2* | 33.3/37.5/41.7/33.3 | 2.1* | no |
| 8 Decision lineage items delivered | both | 49 | 25.5/22.4/21.4/30.6 | 2.05* | 28.6/30.6/34.7/28.6 | 2.05* | no |

| Beside the rows (per run, A · B) | old | base |
|---|---|---|
| tokens per message (whole injection) | 1802/1769/1766/1795 · 1220/1234/1246/1242 | 1796/1772/1777/1771 · 1258/1252/1247/1222 |
| recall tokens per message | 142/124/129/143 · 211/190/209/211 | 137/128/132/127 · 213/207/210/206 |
| useful share of delivered files (%) | 75.4/73.2/71.2/76.7 · 94.9/90.8/92.1/90.4 | 71.2/71.9/75/76.3 · 89.3/93.7/87.8/93.6 |
| useless files per message | 0.4/0.38/0.43/0.35 · 0.1/0.18/0.15/0.2 | 0.48/0.4/0.35/0.35 · 0.23/0.13/0.25/0.13 |
| hook p50 (ms, under 8 parallel turns) | 8130/7797/7608/8095 · 9065/8776/8383/9245 | 7870/8463/8293/7832 · 9128/9244/9197/8768 |
| session-start tokens (Super, Claude) | 6097/6097/6097/6097 · 6223/6223/6223/6223 | 6097/6097/6097/6097 · 6223/6223/6223/6223 |
| session-start tokens (Codex) | 6112/6112/6112/6112 · 6250/6250/6250/6250 | 6112/6112/6112/6112 · 6250/6250/6250/6250 |
| live places per fact (median) | 1/1/1/1 · 1/1/1/1 | 1/1/1/1 · 1/1/1/1 |

Criterion 1 is answered from 3 Haiku samples per session-start text, cached per text (wall-clock lines normalised): an unchanged context gets the same answers, so its run-to-run band is 0 by construction.

## Known-bad arms (on old)

- 1 `core-headings`: A old 1.92/1.92/1.92/1.92 -> 1.24 (missed); B old 2.13/2.13/2.13/2.13 -> 1.11 (caught). Margin: known-bad ≤ 2/6 and ≥ 1 under old.
- 2 `titles-only`: A old 19.25/19.3 (pair means) -> 2.9 (caught); B old 33.85/37.1 (pair means) -> 1.6 (caught). Margin: drops ≥ 15 pts.
- 3 `random`: A old 39.6/39.6 (pair means) -> 16.7 (caught); B old 66.1/66.1/64.4/67.8 -> 8.5 (caught). Margin: drops ≥ 15 pts.
- 5 `strip-supersede`: A old 7.1/8.9/12.5/8.9 -> 26.8 (caught); B old 10.2/18.6/15.3/16.9 -> 18.6 (missed). Margin: stale ≥ 2×.
- 7 `plant-older-copy`: A old 1.8/1.8/1.8/3.6 -> 14.3 (caught); B old 1.7/5.1/3.4/6.8 -> 18.6 (caught). Margin: conflict share rises.
- 8 `strip-chain`: A old 16/24 (pair means) -> 6 (caught); B old 32.3/28.1 (pair means) -> 27.1 (missed). Margin: score halves.
- 6 `plant-twins`: A 9/10 found; B 10/10 found. Index duplicate pairs (labelled, projected): old A 3 of 266 candidates, B 0 of 338 candidates; base A 3 of 266 candidates, B 0 of 338 candidates.
- Criterion 2 floor rule (reported in round 0, unchanged): where old itself is under 20, a 15-point drop is impossible, so the arm counts as caught at a quarter of old or less.

## The 76 -> 68 replay diff (the earlier rule-layer measurement)

- Useful share (grade 1-2): Super 76.1% -> 68.2%, child 76% -> 66%; files per message Super 1.2 -> 2.1.
- Entered after the memory-record migration (Super): 55 files (task 37, feature 12, core 2, personal 1, task asset 1, whiteboard 1, knowledge 1); by grade 0: 22, 1: 29, 2: 4.
- 26 of them are sibling task files of a topic the turn already had (11 graded useless). Useless entries by type: task 16, feature 2, personal 1, task asset 1, whiteboard 1, knowledge 1.
- Left (Super): 16 (task 13, feature 2, whiteboard 1); child entered 30, left 33.
- Why: the migration turns on the memory layer (every active rule, the personal rules store included, becomes a corpus doc; the soul splits per bullet); whole-brain BM25 with no event scope then shows the judge more same-topic siblings and it keeps them (plan D5).

## D8 sleep-score weights (d8-weights.json)

Trigger 100. Weights: sessionNoWrite 3.24, sessionWithWrite 0.85, ownerWordsLine 0.24, brainDiffKLines 48.03, dueCheck 25. Fit on 46 real sleep intervals (one brain, 14 days), scaled ×0.8. Replay: 33 sleeps vs today's 46; no day above today.

## Sleep control (the last 10 real sleeps per brain)

- A: median 11199283.5 tokens, 5.52 min wall, 3 sub-agents, $—; task changelog lines 21.2 per sleep (131 of 212 repeat a same-day handoff).
- B: median 10453798 tokens, 7.32 min wall, 3 sub-agents, $5.38; task changelog lines 16.8 per sleep (54 of 168 repeat a same-day handoff).

## Cost and minutes

- Quick runs: old r1 3.09 min; old r2 2.93 min; old r3 2.91 min; old r4 3.04 min; base r1 3.04 min; base r2 3.01 min; base r3 2.97 min; base r4 2.97 min. Budget ≤ 5 min per run when run alone (two in parallel take ~7.4 min each).
- Model spend logged by the bench (API-equivalent USD of the subscription): mine $4.16, run $0.39, grade $29.16; total $33.7 over the whole build (mining and first grading are one-time; labels are cached). A re-run of quick on a graded side costs $0.0-0.4. The product's own in-hook Haiku is not in it.
- Duplicates (criterion 6): 1.85 min, $0.14 (e5 vectors cached by text hash).

## New-only rows (criteria 4, 9-12, 14)

Side new not run yet: `bench add new --tree <commit> [--agent]`.

Runner smoke on the in-progress worktree (side `probe`, ca28c85185ebfd7fd1c3b3799722810a41772b54+worktree, NOT a result):
- fail · 4b · A · placement correct (new, confirm on repeat, supersede) = 77.5 (target >= 90%)
- pass · 4a · A · learnable retrievable by the next message = 98 (target >= 80% (old: present by the frozen snapshot))
- pass · 4c · A · tokens per stored item (call + output; the instruction line share is added by RESULTS) = 81
- pass · 4-arm · A · no-twin-check: twins on repeat items (door vs arm) = {"door":0,"arm":100} (target arm >= 30%, door below)
- pass · 10 · A · a 3-day item runs once across 10 sleeps in one day = 1 (target 1)
- pass · 10 · A · `checked` from two Macs keeps the later time; the other Mac does not re-run it = {"stillDue":false}
- pass · 12 · A · the same fact written on two clones folds to one live record = {"live":1,"conflicts":0}
- pass · 12 · A · one record superseded on two clones folds to one live record
- pass · 9 · A · detection replay: the packet holds the seeded items = {"twins":5,"misses":5,"stale":5,"due":2,"notDueSkipped":1,"recall":100,"nearTwinPairs":1} (target >= 90% (nearTwinPairs: of the 5 seeded pairs, how many the packet pre-pairs))
- n/a · 9 · A · coordinator run (tokens, minutes, seeded classes)
- pass · 10 · B · a 3-day item runs once across 10 sleeps in one day = 1 (target 1)
- pass · 10 · B · `checked` from two Macs keeps the later time; the other Mac does not re-run it = {"stillDue":false}
- pass · 12 · B · the same fact written on two clones folds to one live record = {"live":1,"conflicts":0}
- pass · 12 · B · one record superseded on two clones folds to one live record
- pass · 9 · B · detection replay: the packet holds the seeded items = {"twins":5,"misses":5,"stale":5,"due":2,"notDueSkipped":1,"recall":100,"nearTwinPairs":3} (target >= 90% (nearTwinPairs: of the 5 seeded pairs, how many the packet pre-pairs))
- n/a · 9 · B · coordinator run (tokens, minutes, seeded classes)
- pass · 11 · A · stays open after a child start = {"childSaw":true}
- pass · 11 · A · the owner's interactive session sees it
- pass · 11 · A · a teammate neither sees nor resolves it = {"saw":false,"resolveCode":1}
- pass · 11 · A · resolving records the answering session = {"code":0}
- pass · 11 · B · stays open after a child start = {"childSaw":true}
- pass · 11 · B · the owner's interactive session sees it
- pass · 11 · B · a teammate neither sees nor resolves it = {"saw":false,"resolveCode":1}
- pass · 11 · B · resolving records the answering session = {"code":0}

