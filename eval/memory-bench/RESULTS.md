# Memory bench results

Written by `bench report` at 2026-12-16T02:15:10.632Z. Targets: `targets.json` (plan hafiza-olcum-araclarla D2). Sides: old = the installed 0.50.3 build, new = fec37df599. Basis R = both brains as they are (pins A, B), N = brain A after one sleep of the new side. Brains A and B; "both" = pooled (D8). Aggregate numbers only (README).

## 1) Rows that miss their target (new on R)

| row | what | scope | value | target | gap | old | new vs old | note
|---|---|---|---|---|---|---|---|---|
| 1 | Big picture, zero tools: share of gold points the session-start text states | super | 53.8% | >= 80% | misses by 26.15 | 52.2% | better |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | super | 46.7% | >= 75% | misses by 28.33 | 47.8% | same |
| 1 | Big picture, zero tools: share of gold points the session-start text states | child | 53.8% | >= 60% | misses by 6.15 | 53.8% | same |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | child | 37.2% | >= 75% | misses by 37.83 | 41.7% | same |
| 1 | Big picture, zero tools: share of gold points the session-start text states | member | 53.8% | >= 80% | misses by 26.15 | 53.8% | same |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | member | 45% | >= 75% | misses by 30 | 50% | same |
| 1 | Big picture, zero tools: share of gold points the session-start text states | codex | 53.8% | >= 80% | misses by 26.15 | 53.8% | same |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | codex | 50% | >= 75% | misses by 25 | 45.5% | same |
| 4b | Placement correct | both (15 Dec, new) | 86.3% | >= 90% | misses by 3.75 | — | — |
| 4c | Real key questions not in the brain | both, audited | 76.2% | <= 10% | misses by 66.19 | — | — | same brain for both sides
| 2 | Right context on the message (in-brain key questions, injected text states the answer) | in-brain key, both | 28.9% | >= 80% | misses by 51.1 | 28.9% | same |
| 3 | Needed record arrives (in-brain cases) | in-brain, both | 58.3% | >= 80% | misses by 21.7 | 55% | better |
| 5 | Stale value served (injection) | both | 13.9% | <= 3% | misses by 10.9 | 14.8% | same |
| 7 | Contexts holding two values of one fact | both | 2.9% | <= 2% | misses by 0.9 | 2.9% | same |
| 8 | Lineage items delivered on lineage turns | both | 24.5% | >= 80% | misses by 55.5 | 24.8% | same |
| T | Agent with tools: correct answer on in-brain cases | in-brain, both | 68.8% | >= 95% | misses by 26.2 | 50% | better |
| E1 | Tool calls to a correct answer (median) | median | 4 | <= 1.5 | misses by 2.5 | 3 | worse |
| E2 | Tokens of the answering session (median) | median | 107969.5 | <= 77513.1 | misses by 30456.4 | 110733 | better |
| E3 | Context fill above the empty-brain baseline (median peak) | median | 25927 | <= 18174.8 | misses by 7752.2 | 25964 | same |
| E4s | Seconds per answer (median) | median | 29.6 | <= 21.6 | misses by 7.97 | 30.9 | same |
| E4u | USD per answer (median) | median | 0.142 | <= 0.1 | misses by 0.04 | 0.1495 | same |
| S1 | Sleep wall time | brain A | 6.1 | <= 2.8 | misses by 3.37 | 5.5 | worse |
| S2 | Sleep tokens (main + sub-agents, deduped) | brain A | 9525268 | <= 5599641.8 | misses by 3925626.25 | 11199283.5 | better |
| S3 | Slowest sleep agent's wall | brain A | 6.1 | <= 2.8 | misses by 3.34 | 5.5 | worse | old per-agent wall is not recorded; compared with old's whole wall (a looser bar than the plan's)
| S4 | Seeded sleep items handled | brain A | 44.4% | >= 90% | misses by 45.6 | — | — | old sleep not run tonight
| L50 | One message alone: hook p50 | worse brain | 6746 | <= 3000 | misses by 3746 | 6840 | same |
| L95 | One message alone: hook p95 | worse brain | 11105 | <= 6000 | misses by 5105 | 10782 | same |
| Lss | Session start | worse brain | 2576 | <= 2000 | misses by 576 | 2631 | same |

## 2) Quality: rows 1-8 and T

| row | what | scope | value | target | gap | old | new vs old | note
|---|---|---|---|---|---|---|---|---|
| 1 | Big picture, zero tools: share of gold points the session-start text states | super | 53.8% | >= 80% | misses by 26.15 | 52.2% | better |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | super | 46.7% | >= 75% | misses by 28.33 | 47.8% | same |
| 1 | Big picture, zero tools: share of gold points the session-start text states | child | 53.8% | >= 60% | misses by 6.15 | 53.8% | same |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | child | 37.2% | >= 75% | misses by 37.83 | 41.7% | same |
| 1 | Big picture, zero tools: share of gold points the session-start text states | member | 53.8% | >= 80% | misses by 26.15 | 53.8% | same |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | member | 45% | >= 75% | misses by 30 | 50% | same |
| 1 | Big picture, zero tools: share of gold points the session-start text states | codex | 53.8% | >= 80% | misses by 26.15 | 53.8% | same |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | codex | 50% | >= 75% | misses by 25 | 45.5% | same |
| 4a | Learnable retrievable by the next message | both (15 Dec, new) | 94% | >= 90% | meets | — | — |
| 4b | Placement correct | both (15 Dec, new) | 86.3% | >= 90% | misses by 3.75 | — | — |
| 4c | Real key questions not in the brain | both, audited | 76.2% | <= 10% | misses by 66.19 | — | — | same brain for both sides
| 2 | Right context on the message (in-brain key questions, injected text states the answer) | in-brain key, both | 28.9% | >= 80% | misses by 51.1 | 28.9% | same |
| 3 | Needed record arrives (in-brain cases) | in-brain, both | 58.3% | >= 80% | misses by 21.7 | 55% | better |
| 5 | Stale value served (injection) | both | 13.9% | <= 3% | misses by 10.9 | 14.8% | same |
| 5T | Agent's final answer stale or ambiguous | agent with tools | 0% | <= 2% | meets | 25% | better |
| 7 | Contexts holding two values of one fact | both | 2.9% | <= 2% | misses by 0.9 | 2.9% | same |
| 8 | Lineage items delivered on lineage turns | both | 24.5% | >= 80% | misses by 55.5 | 24.8% | same |
| 8T | Agent with tools: lineage items in its answer | agent with tools | 100% | >= 90% | meets | 100% | same |
| T | Agent with tools: correct answer on in-brain cases | in-brain, both | 68.8% | >= 95% | misses by 26.2 | 50% | better |

T (agent with tools, Sonnet, 16 in-brain cases new / 16 old): correctness tolerance from the A/A pair = 18.8 points; differences under it are below T's resolution (D4/D5). Rows 2 and 3 count audited in-brain cases only; 5 and 8 audited ok cases.

### New on basis N (brain A after the new side's own sleep)

| row | what | scope | value | target | gap | old | new vs old | note
|---|---|---|---|---|---|---|---|---|
| 1 | Big picture, zero tools: share of gold points the session-start text states | super | 56.5% | >= 80% | misses by 23.48 | 52.2% | better |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | super | 50.8% | >= 75% | misses by 24.17 | 47.8% | same |
| 1 | Big picture, zero tools: share of gold points the session-start text states | codex | 65.2% | >= 80% | misses by 14.78 | 53.8% | better |
| 1u | Understanding it: Sonnet answers the six questions from that text alone | codex | 66.2% | >= 75% | misses by 8.83 | 45.5% | better |
| 2 | Right context on the message (in-brain key questions, injected text states the answer) | in-brain key, both | 0% | >= 80% | misses by 80 | 28.9% | worse |
| 3 | Needed record arrives (in-brain cases) | in-brain, both | 66.7% | >= 80% | misses by 13.3 | 55% | better |
| 5 | Stale value served (injection) | both | 7.1% | <= 3% | misses by 4.1 | 14.8% | better |
| 5T | Agent's final answer stale or ambiguous | agent with tools | — | <= 2% | no value | 25% | — |
| 7 | Contexts holding two values of one fact | both | 0% | <= 2% | meets | 2.9% | better |
| 8 | Lineage items delivered on lineage turns | both | 18% | >= 80% | misses by 62 | 24.8% | worse |
| 8T | Agent with tools: lineage items in its answer | agent with tools | 100% | >= 90% | meets | 100% | same |
| T | Agent with tools: correct answer on in-brain cases | in-brain, both | 50% | >= 95% | misses by 45 | 50% | same |
| E1 | Tool calls to a correct answer (median) | median | 3 | <= 1.5 | misses by 1.5 | 3 | same |
| E2 | Tokens of the answering session (median) | median | 63994 | <= 77513.1 | meets | 110733 | better |
| E3 | Context fill above the empty-brain baseline (median peak) | median | 15827.5 | <= 18174.8 | meets | 25964 | better |
| E4s | Seconds per answer (median) | median | 23.5 | <= 21.6 | misses by 1.87 | 30.9 | better |
| E4u | USD per answer (median) | median | 0.1036 | <= 0.1 | misses by 0 | 0.1495 | better |

## 3) Efficiency (E, D15) and sleep (S, D17)

| row | what | scope | value | target | gap | old | new vs old | note
|---|---|---|---|---|---|---|---|---|
| E1 | Tool calls to a correct answer (median) | median | 4 | <= 1.5 | misses by 2.5 | 3 | worse |
| E2 | Tokens of the answering session (median) | median | 107969.5 | <= 77513.1 | misses by 30456.4 | 110733 | better |
| E3 | Context fill above the empty-brain baseline (median peak) | median | 25927 | <= 18174.8 | misses by 7752.2 | 25964 | same |
| E4s | Seconds per answer (median) | median | 29.6 | <= 21.6 | misses by 7.97 | 30.9 | same |
| E4u | USD per answer (median) | median | 0.142 | <= 0.1 | misses by 0.04 | 0.1495 | same |
| S1 | Sleep wall time | brain A | 6.1 | <= 2.8 | misses by 3.37 | 5.5 | worse |
| S2 | Sleep tokens (main + sub-agents, deduped) | brain A | 9525268 | <= 5599641.8 | misses by 3925626.25 | 11199283.5 | better |
| S3 | Slowest sleep agent's wall | brain A | 6.1 | <= 2.8 | misses by 3.34 | 5.5 | worse | old per-agent wall is not recorded; compared with old's whole wall (a looser bar than the plan's)
| S4 | Seeded sleep items handled | brain A | 44.4% | >= 90% | misses by 45.6 | — | — | old sleep not run tonight

Efficiency verdict new vs old (D15): **R same**, **N worse**. E bands = the A/A spread of each median (E1 0, E2 2159, E3 3144, E4 2.8 s). E3 = median peak context minus the empty-brain baseline (old 10184, new 10088 tokens).
Sleep: new = one sleep on brain A's seeded copy (6.13 min, 9.53M tokens, $4.13, 0 sub-agents, seeded 8/18, owner questions 0); old = the median of the owner's last 10 real sleeps (5.52 min, 11.2M tokens, 3 sub-agents): real sleeps of the live brain, not the same seeded copy, so S compares sizes of work, not a matched pair.

### B8 candidate (twin listing) beside new, same seeded copy, one run each

| | min | tokens | $ | twins | misses | stale | due | notDueSkipped | handled |
|---|---|---|---|---|---|---|---|---|---|
| new | 6.13 | 9.53M | 4.13 | 0 | 4 | 2 | 1 | 1 | 8/18 |
| b8 | 4.25 | 4.58M | 2.44 | 3 | 0 | 2 | 0 | 1 | 6/18 |

B8 ships when S1-S3 move and S4 is not worse: S1-S3 moved, S4 worse → **does not ship on this evidence**. One run per side: a single sleep's variance is not measured, so this is a direction, not a proof. Due checks on a copy cannot be verified by the sleep (no live system to check), so "due" counts are not a product miss.

Per agent (new):main 6.1 min 9525k tok. Seeded classes: twins 0, misses 4, stale 2, due 1, notDueSkipped 1, missesInTasks 2.

## 4) Latency (L) and day-zero cost (K)

| row | what | scope | value | target | gap | old | new vs old | note
|---|---|---|---|---|---|---|---|---|
| L50 | One message alone: hook p50 | worse brain | 6746 | <= 3000 | misses by 3746 | 6840 | same |
| L95 | One message alone: hook p95 | worse brain | 11105 | <= 6000 | misses by 5105 | 10782 | same |
| Lss | Session start | worse brain | 2576 | <= 2000 | misses by 576 | 2631 | same |
| Kinj | Injection tokens per message | both | 1527 | <= 2000 | meets | 1569 | same |
| Kss | Session-start tokens (Super) | worse brain | 6229 | <= 6500 | meets | 6312 | better |
| Kusd | In-hook model $ per message | worse brain | 0.003 | <= 0.003 | meets | 0.003 | same |

One message at a time on a warm route server (D10). In-hook model share of hook time: old A 82.2%, B 80.1%; new A 81.6%, B 81%.

## 5) Where it is lost (funnel, D11) and how the agent found it

| run | set | cases | S1 in reach | S2 shortlisted | S3 delivered | S4 states it | in session start |
|---|---|---|---|---|---|---|---|
| old-full-plain-e1 | key | 15 | 53.3% | 53.3% | 40% | 33.3% | 26.7% |
| old-full-plain-e1 | lineage | 18 | 33.3% | 33.3% | 27.8% | 16.7% | 22.2% |
| old-full-plain-e1 | stale | 6 | 50% | 50% | 0% | 16.7% | 83.3% |
| new-full-plain-e1 | key | 15 | 53.3% | 53.3% | 46.7% | 33.3% | 26.7% |
| new-full-plain-e1 | lineage | 18 | 33.3% | 33.3% | 27.8% | 16.7% | 22.2% |
| new-full-plain-e1 | stale | 6 | 50% | 50% | 0% | 16.7% | 83.3% |
| new-quick-plain-e1-N | key | 9 | 66.7% | 66.7% | 55.6% | 0% | 0% |
| new-quick-plain-e1-N | lineage | 10 | 20% | 20% | 20% | 20% | 0% |
| new-quick-plain-e1-N | stale | 3 | 0% | 0% | 0% | 0% | 0% |

T, where the answer came from (injected = already in the hook text, recall/grep+read = it searched then read the evidence file): old injected 8, other 5, grep+read 2, recall+read 1; new injected 8, other 6, grep+read 2; new on N injected 2.

### Known-bad arms for T (on old) and the Opus check

- drop-needed (key): correct 25% → 28.6% (T blind; margin −50 points)
- strip-chain (lineage): items 100% → 75% (8T blind; margin halves)
- strip-supersede (stale): stale answers 25% → 50% (moves 5T; margin at least doubles)
- hooks-off (key): median calls 4 → 4 (E blind to injection; margin +1)
- A/A: correct 8 vs 9 of 16; medians calls 3 / 3, tokens 110733 / 108574.
- Opus check (D3): Opus and Sonnet disagree on correctness in 0 of 0 quick cases: Sonnet stands.
- Leaks (reads outside the copy, or a program other than a read-only one): 1 of 62 sessions. Deny probe: pass.

Case audit (D6): 94 audited, 3 dropped, key questions in brain 15, not in brain 48, flipped by T 0.

## 6) Sanity pass (D18)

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

## 7) Bench cost and minutes

| command | $ |
|---|---|
| grade | 9.23 |
| sleep | 6.57 |
| T-old-R-full-plain-sonnet | 3.31 |
| T-new-R-full-plain-sonnet | 2.48 |
| T-old-R-full-plain-sonnet-aa | 2.29 |
| audit | 2.18 |
| T-old-R-full-drop-needed-sonnet | 1.25 |
| old-quick-plain-e1 | 1.02 |
| new-quick-plain-e1 | 0.98 |
| T-old-R-full-hooks-off-sonnet | 0.81 |
| T-old-R-full-strip-chain-sonnet | 0.68 |
| T-old-R-full-strip-supersede-sonnet | 0.52 |
| new-quick-plain-e1-N | 0.31 |
| T-new-N-quick-plain-sonnet | 0.21 |
| T-old-R-quick-plain-sonnet-smoke | 0.19 |
| T-old-R-full-empty-sonnet | 0.14 |
| T-new-R-full-empty-sonnet | 0.13 |
| agent | 0.09 |

Minutes: old-full-plain-e1 6.6; new-full-plain-e1 6.4; old-quick-plain-e1 2.8; new-quick-plain-e1 2.8; new-quick-plain-e1-N 2.3; T-old-R-full-plain-sonnet 0.9; T-old-R-full-plain-sonnet-aa 2.7; T-new-R-full-plain-sonnet 2.7; T-new-N-quick-plain-sonnet 0.8; T-old-R-full-empty-sonnet 0.9; T-new-R-full-empty-sonnet 0.8; T-old-R-quick-plain-opus 0. Night total (bench + in-hook model calls, API-equivalent): $38.84 since 2026-12-16T00:56:23Z (cap $35). Targets: quick ≤ 6 min and ≤ $2, full ≤ 15 min and ≤ $4, epoch ≤ 45 min and ≤ $30.

## 8) Earlier tables (15 Dec epoch, `bench score`)

Written by `bench score` at 2026-12-16T02:15:10.732Z. Aggregate numbers only; cases, labels, runs and every text live in the private store (see README). Sides: old = the installed 0.50.3 build (5504c9d358), base = c9b768f3d (D15), new = fec37df599 (`bench add new --tree <commit>`). Two brains, shown as A and B; each cell reads A · B.

Every cell pools the agent kinds of its runs. Suite: quick for C1, C6 and C7 on brain A; full (every set as the three agent kinds) for C2, C3, C5, C7 on brain B and C8. A value is the mean of up to 4 runs; band = the spread of the two half-means; a cell over its tolerance (±2 points; C1 ±0.12 on 0-6; C6 ±0.02 pairs per context) after 4 runs is "not resolvable" and gets no verdict. Base was measured on quick only (q), with one C1 sample set.

### The eight rows

| # | Criterion | suite | old | base | new | band old / new | known-bad on old (arm) | margin | test valid? | verdict new vs old |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Big picture, zero tools (gold points, min over surfaces, 0-6) | quick · quick | (1.74) · (1.63) | 1.92 · 2.13 | 2.09 · (1.65) | 0.13/0.05 · 0.71/0.37 | 0.73 · 0.47 (core-blank) | known-bad ≤ 2/6 and ≥ 1 under old | caught · caught | not resolvable (band 0.13) · not resolvable (band 0.71) |
| 2 | Key question answerable from injection | full · full | 14.05 · (36.8) | 15.33q · 35.9q | (12.75) · (34.15) | 1.9/3.6 · 2.7/5.4 | 2.65 · 1.6 (titles-only) | drops ≥ 15 pts | caught (floor rule) · caught | not resolvable (band 3.6) · not resolvable (band 5.4) |
| 3 | Needed-record recall | full · full | 36.55 · 52.28 | 37.5q · 50.97q | 37.5 · 52.05 | 0/1.9 · 0.65/0.6 | 3.8 · 6.8 (random) | drops ≥ 15 pts | caught · caught | same · same |
| 4 | Learnables retrievable by next message | new-only | n/a | n/a | 96 · 92 | — | 0→100% · 0→100% (no-twin-check, twins door→arm) | twins ≥ 30% | caught · caught | meets ≥ 80% · meets ≥ 80% (old has no write door) |
| 5 | Stale-served rate | full · full | 8.48 · 17.4 | 10.25q · 15.68q | 6.25 · 17.75 | 0.85/0.5 · 0.3/1.7 | 30.4 · 39 (strip-supersede) | stale ≥ 2× | caught · caught | better · same |
| 6 | Duplicate pairs per delivered context | quick · quick | 0 · 0 | 0 · 0 | 0 · 0 | 0/0 · 0/0 | 9/10 · 10/10 (plant-twins) | ≥ 8/10 planted found | caught · caught | same · same |
| 7 | Contexts holding two values of one fact | quick · full | 2.25 · 5.23 | 3.15 · 3.4q | 1.8 · 4.25 | 0.9/1.8 · 0.25/0.5 | 14.3 · 18.6 (plant-older-copy) | conflict share rises | caught · caught | same · same |
| 8 | Decision lineage items delivered | full · full | 21.33 · 32.3 | 25q · 36.45q | 24.5 · (33.5) | 0.05/1.7 · 0.7/2.4 | 1.3 · 0.7 (strip-chain) | score halves | caught · caught | better · not resolvable (band 2.4) |

A value in brackets is a cell over its tolerance (shown, not scored). q = base on quick, not the cell's suite. Known-bad: the arm's value on old in the cell's suite against old's mean; "blind" = the arm cannot be told from old by the stated margin.

### Cells (items, runs, band)

| # | brain | suite | items | old runs | old band | new runs | new band | old | new |
|---|---|---|---|---|---|---|---|---|---|
| 1 | A | quick | 6 q x 4 surfaces | 1.92/1.68/1.77/1.57 | 0.13 | 1.92/2.31/2.1/2.03 | 0.05 | not resolvable | ok |
| 1 | B | quick | 6 q x 4 surfaces | 2.13/1.84/1.36/1.18 | 0.71 | 1.27/1.67/2/1.67 | 0.37 | not resolvable | not resolvable |
| 2 | A | full | 105 | 18.6/11.4/16.7/9.5 | 1.9 | 16.7/12.4/9/12.9 | 3.6 | ok | not resolvable |
| 2 | B | full | 93 | 41.9/34.4/39.2/31.7 | 2.7 | 32.8/30.1/42.5/31.2 | 5.4 | not resolvable | not resolvable |
| 3 | A | full | 78 | 37.2/35.9/35.9/37.2 | 0 | 37.2/39.7/35.9/37.2 | 1.9 | ok | ok |
| 3 | B | full | 234 | 52.6/52.6/52.6/51.3 | 0.65 | 51.3/53.4/52.6/50.9 | 0.6 | ok | ok |
| 5 | A | full | 168 | 10.1/6/10.1/7.7 | 0.85 | 6/6.5 | 0.5 | ok | ok |
| 5 | B | full | 177 | 14.7/19.8/19.8/15.3 | 0.3 | 16.9/18.6 | 1.7 | ok | ok |
| 6 | A | quick | 56 | 0/0/0/0 | 0 | 0/0/0/0 | 0 | ok | ok |
| 6 | B | quick | 59 | 0/0/0.01/0 | 0 | 0/0/0/0 | 0 | ok | ok |
| 7 | A | quick | 56 | 1.8/1.8/1.8/3.6 | 0.9 | 1.8/3.6/0/1.8 | 1.8 | ok | ok |
| 7 | B | full | 177 | 5.1/5.1/7.3/3.4 | 0.25 | 4/4.5 | 0.5 | ok | ok |
| 8 | A | full | 75 | 18.7/24/21.3/21.3 | 0.05 | 26/21.3/26.7/24 | 1.7 | ok | ok |
| 8 | B | full | 72 | 33.3/30.6/30.6/34.7 | 0.7 | 31.3/33.3/31.9/37.5 | 2.4 | ok | not resolvable |

C1 runs carry their own Haiku samples (sample sets 1-4, 3 samples per text each): the session-start text is byte-identical across runs (pinned clock), so the C1 band is the answerer's own noise.

### Beside the rows (quick, mean of the complete runs, A · B)

| measure | old | base | new |
|---|---|---|---|
| tokens per message (whole injection) | 1783 · 1235.5 | 1779 · 1244.75 | 1753.5 · 1218 |
| recall tokens per message | 134.5 · 205.25 | 131 · 209 | 129 · 198.5 |
| useful share of delivered files (%) | 74.13 · 92.05 | 73.6 · 91.1 | 73.05 · 92.45 |
| useless files per message | 0.39 · 0.16 | 0.4 · 0.19 | 0.39 · 0.14 |
| session-start tokens (Super, Claude) | 6097 · 6223 | 6097 · 6223 | 6063 · 6060 |
| session-start tokens (Codex) | 6112 · 6250 | 6112 · 6250 | 6077 · 6085 |
| hook p50 (ms, 8 parallel turns per brain) | 7907.5 · 8867.25 | 8114.5 · 9084.25 | 8689.5 · 9659 |

### Both brains pooled (information; not a verdict cell)

| # | suite | old runs | old band | new runs | new band |
|---|---|---|---|---|---|
| 2 | full | 29.5/22.2/27.3/19.9 | 2.25 | 24.2/20.7/24.7/21.5 | 0.65 |
| 3 | full | 48.7/48.4/48.4/47.8 | 0.45 | 47.8/50/48.4/47.4 | 1 |
| 5 | full | 12.5/13/15.1/11.6 | 0.6 | 11.6/12.8 | 1.2 |
| 7 | full | 3.2/3.5/4.9/2.3 | 0.25 | 2.3/2.6 | 0.3 |
| 8 | full | 25.9/27.2/25.9/27.9 | 0.35 | 28.6/27.2/29.3/30.6 | 2.05 |

### Known-bad arms (on old)

- 1 `core-blank` (quick · quick): A old 1.74 -> 0.73 (caught); B old 1.63 -> 0.47 (caught). Margin: known-bad ≤ 2/6 and ≥ 1 under old.
- 2 `titles-only` (full · full): A old 14.05 -> 2.65 (caught (floor rule)); B old 36.8 -> 1.6 (caught). Margin: drops ≥ 15 pts.
- 3 `random` (full · full): A old 36.55 -> 3.8 (caught); B old 52.28 -> 6.8 (caught). Margin: drops ≥ 15 pts.
- 5 `strip-supersede` (full · full): A old 8.48 -> 30.4 (caught); B old 17.4 -> 39 (caught). Margin: stale ≥ 2×.
- 7 `plant-older-copy` (quick · full): A old 2.25 -> 14.3 (caught); B old 5.23 -> 18.6 (caught). Margin: conflict share rises.
- 8 `strip-chain` (full · full): A old 21.33 -> 1.3 (caught); B old 32.3 -> 0.7 (caught). Margin: score halves.
- 6 `plant-twins`: A 9/10 found; B 10/10 found. Index duplicate pairs (labelled, projected): old A 3 of 266, B 0 of 338; base A 3 of 266, B 0 of 338; new A 3 of 266, B 0 of 338.
- Recipes (bench side only, never a product flag) are in <store>/cases/known-bad.json; core-blank, strip-supersede and strip-chain were made stronger in round 3. The C2 floor rule (round 0, unchanged): where old itself is under 20, a 15-point drop is impossible, so the arm counts as caught at a quarter of old or less.

### Cost and minutes per suite run (criterion 16: quick ≤ 5 min and ≤ $3; full ≤ 30 min and ≤ $15)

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

Bench $ = the bench's own model calls for that run (zero-tool answers + grading; API-equivalent USD of the subscription); the product's own in-hook Haiku is not in it. A full run is made one brain at a time (two calls; minutes add up). Total bench spend over the whole build: mine $11.19, run $3.29, grade $65.25, agent $12.11, audit $2.18, sleep $6.57; $100.59.

### New-only rows (criteria 4, 9-12, 14) on side new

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

### The 76 -> 68 replay diff (the earlier rule-layer measurement)

- Useful share (grade 1-2): Super 76.1% -> 68.2%, child 76% -> 66%; files per message Super 1.2 -> 2.1.
- Entered after the memory-record migration (Super): 55 files (task 37, feature 12, core 2, personal 1, task asset 1, whiteboard 1, knowledge 1); by grade 0: 22, 1: 29, 2: 4.
- 26 of them are sibling task files of a topic the turn already had (11 graded useless). Useless entries by type: task 16, feature 2, personal 1, task asset 1, whiteboard 1, knowledge 1.
- Left (Super): 16 (task 13, feature 2, whiteboard 1); child entered 30, left 33.

### D8 sleep-score weights (d8-weights.json)

Trigger 100. Weights: sessionNoWrite 3.24, sessionWithWrite 0.85, ownerWordsLine 0.24, brainDiffKLines 48.03, dueCheck 25. Fit on 46 real sleep intervals (one brain, 14 days), scaled ×0.8. Replay: 33 sleeps vs today's 46; no day above today.

### Sleep control (the last 10 real sleeps per brain)

- A: median 11199283.5 tokens, 5.52 min wall, 3 sub-agents; task changelog lines 21.2 per sleep.
- B: median 10453798 tokens, 7.32 min wall, 3 sub-agents; task changelog lines 16.8 per sleep.

Clock pin: every run pins the side's clock to the snapshot's moment (a bench-side Date shim, never a product flag), so time-dependent product text reads the same on every run.


