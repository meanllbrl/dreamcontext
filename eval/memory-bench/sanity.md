Sanity pass of the 16 Dec night (plan hafiza-olcum-araclarla D18). Aggregate findings only; cases live in the private store.

**Cells at 0 or 100.** Row 2 on basis N reads 0% and T on N 50%: N's quick suite holds 9 key and 2 T cases, so one case moves T by 50 points. N cells are a direction, never a verdict. 8T at 100% on both sides: the lineage T cases are few (2 per brain) and the strip-chain arm moved it only to 75%, so 8T is near blind (margin halves, as the arm line says).

**Blind arms.** drop-needed leaves T at 25% → 28.6%: T is blind to removing the needed file on this set, because the agent answers most key questions it gets right from other files or from the injection. hooks-off leaves median tool calls at 4 → 4: E1 does not see injection. Both are stated beside the rows; a T or E1 change smaller than these margins is not evidence.

**A/A and T resolution.** The A/A pair of the old side gave 8 vs 9 correct of 16 (tolerance 18.8 points). New's T 68.8% vs old 50% is exactly one tolerance apart: "better" is the edge of what T can tell, not a settled gain.

**Row 4c (76% of real key questions not in the brain).** Mostly strict golds on session detail (exact counts such as "11 fixes", "19x", a commit hash) that the brain never stored in that form. It is the same brain for both sides, so it bounds rows 2 and T for both and is not a side difference.

**Funnel.** The loss is before the shortlist: the needed file is within the keyword channel's reach in 53% of key and 33% of lineage cases, and S2 equals S1 in every set (the shortlist drops nothing the search reached). Delivery then loses 7-13 points and "the delivered text states the answer" another 7-11. The first lever is reach (search), not the judge.

**Sleep S4 checker gap (fixed, 18d49094a).** The checker looked only at records; the coordinator places an owner's ask as a task criterion by design. A seeded miss now counts when a live record or a task line the sleep added (≥ 4 content words, overlap ≥ 0.5) holds it; re-scored on the slept copies: new 6 → 8/18 (two asks found as task lines, checked by eye), B8 stays 6/18 (B8 wrote the window's real owner asks as criteria, none of the five seeded ones).

**Due checks are unverifiable on a copy.** The two seeded due checks ask the sleep to check a live system; on a copy there is none, so a "due 0" is not a product miss. The copy also lacks `core/RELEASES.json`, so the sleep's release step reads ENOENT on both sides.

**B8 one run each.** B8 halved time and tokens (4.25 min, 4.58M vs 6.13 min, 9.53M) and found 3 of 5 twins (new 0), but handled 0 of 5 seeded misses (new 4). One sleep per side; the variance of a sleep is not measured, so B8 does not ship on this evidence and needs a second run per side before any decision.

**Leaks.** The report counts 1 session (2 records) as leaks; read by eye, both are reads inside the copy: a session ran `strings` and `python3` on the copy's own recall cache (not on the read-only program list), and one truncated record of a `cd <copy> && pwd && grep` chain. Zero reads outside the copy; deny probe passed.

**Night cap overrun.** The night total ended at $38.84 against a $35 cap: the run phases check the cap, grading does not, and the night's grading (grade $6.9, T grading $2.3) ran after the runs had used $29.6. The Opus check (D3) was skipped by the cap, so "Sonnet stands" rests on no Opus sample tonight. Next time a run phase must reserve its grading cost under the cap.

**Old sleep.** Not run (Super's call): old S1-S3 are the median of the owner's last 10 real sleeps of the live brain, not the seeded copy, so S compares sizes of work, not a matched pair.

## 16 Dec re-measure: section search and judge skip (side `sec` = ee314e09c)

**What changed in the test and why.**
- *Key-question set reviewed* (`bench audit-key`, `mine/key-review.mts`). Row 4c said 76% of mined key questions had no answer in the brain. Two causes: (1) 27 of 66 asked for the live status of work in flight ("is it done yet?"), which memory is not meant to hold: marked `ok: false` and dropped, not replaced; (2) the first audit's grep missed answers inside long files, the same file-vs-section root the product had. A Sonnet re-audit of the 26 durable not-in-brain cases over the section search's top 8 blocks found 14 in the brain (`flippedBy: reaudit-sections`, the evidence path had to be among the blocks shown). Key now: 38 ok, 26 in the brain, 12 not (4c 76% to 32%). Backup of the earlier audit kept beside it in the private store.
- *T draw changed with the audit*, so old was re-run on the new draw (tag e2) beside the new side: never compared across draws.
- *Ownership guard false positive*: the owner's live CLI re-caches this job's own task notes (which quote bench paths) into the real brain's `.recall-cache`. The cache is derived from source files, which stay scanned, so it is now pruned.
- *Night cap removed*: the default $35 night cap stopped the T runs; the owner set no cap. Only a command's own `--max-usd` remains, as a runaway stop.

**Results (quick suite, audited in-brain cases, both brains pooled; old's own 5 quick runs give the band).**
- Injected text states the answer fully: 15.4% to 26.9% (old band 11.5-15.4); fully or partly: 46.2% to 51.9% (band 40.4-46.2).
- Needed file arrives: 44.4% to 55.6% (band 42.2-46.7). Lineage items: 27.6% to 41.8% (band 21.4-30.6).
- Funnel (key, 26): reach 65% to 77%, delivered 35% to 62%, delivered text states the answer 15% to 27%. Lineage (18): states 22% to 50%. Stale (6): current file delivered 0% to 67%.
- Worse: tokens per message 1,520 to 1,593 (+5%, band top 1,520); stale value served 13.0% to 16.5% of 115 turns (band 8.7-13.9); two values of one fact 2.6% to 7.8% (band 1.7-5.2). The current value is served far more often (35.7% to 53%), so stale-with-current turns rise while stale-only turns fall (12 to 10). The stale and conflict rows are a regression against their targets and are reported as such.
- T (16 cases, same draw): old 7, new 6 correct; key 2 vs 0 correct, but partly 3 vs 6: counting partly as half, 3.5 vs 3 of 8. The night's A/A pair moved by 1 case of 16, so T cannot tell these apart. Efficiency: median tool calls 3 to 2, tokens 123k to 99k, context peak 35k to 33k, $0.153 to $0.137 per answer.
- Wait: the bench's hook p50 ran at load average 16-18 (other sessions), so old itself moved from 6.8 s (night) to 8.9 s; no hook latency verdict from this run. In process, interleaved, on the pinned brains: search per message p50 19 ms to 80 ms (+60 ms, under 1% of the 6.8 s wait), corpus build unchanged. The judge skip leaves out the in-hook model on 22 of 190 real owner turns of 7 days (status and greetings), each about 5.8 s.
- One T "leak" on old is a `cd` into the copy itself (a truncated Bash record), as in the night's pass.
- Spend of the re-measure: about $10 (bench $9.16 + in-hook calls $0.82), plus about $1 earlier in the job.

## 16 Dec, fix of the red rows (side `sec3` = 950515aba, bench rules pinned in 7c1fee0e1)

**Root.** The stale values were never superseded records. They came from OLDER sections of files that keep history (task changelog entries, dated decisions, archive copies): section search showed a file's best-matching block whatever its age, and the in-hook judge saw no dates, so it delivered an old-status file beside a newer one.

**Fixes.** (1) A file still ranks by its best block but shows the newest dated block scoring at least half of the best (an undated best block stays). (2) Each judged passage carries the day it was written (block date, else the file's updated day) and the per-turn judge prompt keeps only the newer of two values of one thing.

**Results (quick suite, audited, pooled; old = old-quick-plain-e1; sec3 two runs, e1 and e3).**
- Stale value served: old 13.0%, sec 16.5%, sec3 9.6% / 11.3%. Two values side by side: 2.6%, 7.8%, 2.6% / 1.7%. Both rows are now at or below old; the conflict row meets its 2% target on e3, the stale row (target 3%) does not.
- Gains kept: fully states the answer 15.4% to 26.9% / 38.5%; in or partly 46.2% to 53.8% / 59.6%; needed file 44.4% to 57.8% / 62.2%; lineage 27.6% to 35.7% / 32.7%; current value served 35.7% to 46.1% / 49.6%; useful share 93.2% to 95.9% / 98%.
- Tokens per message: old 1,520, sec3 e3 1,530 (+0.7%). The e1 figure (1,658) was a bench flaw, not the product: work copies read the owner's LIVE `~/.dreamcontext/me/rules.json`, and two person-global rules he repeated that day reached every turn of whichever side ran later (rules block 4,047 to 4,527 chars). Fixed at the root: a work copy takes the rules pinned with its snapshot. On e3 the rule ids delivered match old on every case.
- T (16 cases, e2 draw): old 7, sec 6, sec3 8 correct; tool calls 3 / 2 / 2.5; tokens 123k / 99k / 92k; $0.153 / $0.137 / $0.128. Inside the A/A band.
- Search cost in process (interleaved, idle machine, load 2-4): p50 dc 62 to 65 ms, the second brain 53 to 54 ms against `sec` (3 rounds): the shown-block pick adds no measurable cost. Against old: p50 15 to 65 ms (dc), 15 to 55 ms (the second brain); p95 120-190 to 170-250 ms. Section scoring is the cost, under 1% of the 6.8 s message wait.

**What is left and is not retrieval.** 8 stale-only turns of 115: the only delivered file itself holds the old status (task criteria never ticked, an archive copy). That is brain content, a sleep and doc-hygiene job. Gold flaw: on dc-n04 and dc-n05 the gold "current" value is older than the snapshot, so all three sides give near-identical answers graded stale (T staleShare 50% on sec3 is this artifact).

**Reviewer round 2 PASS**, three non-blocking notes kept open: an undated block takes its file's updated day as its written day; a future date (a due date) in a block's head counts as newer; agent-search candidates also carry the written line. Spend of this fix: about $8.
