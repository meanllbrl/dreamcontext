# memory-bench

The replay bench of plan `hafiza-yeni-yon` (C1): old vs new memory on frozen copies of two real brains, with a
known-bad arm per criterion that the test must catch. Results: `RESULTS.md` (written by `bench score`, aggregate
numbers only; brains are shown by neutral labels A and B).

```
TSX=$(ls -d ~/.npm/_npx/*/node_modules/tsx/dist/cli.mjs | head -1)   # or MEMORY_BENCH_TSX=...
node $TSX eval/memory-bench/bench.mts <command>
```

## Private store (owner data never enters this repo)

Everything that holds owner text or brain excerpts lives outside the code repo, in a private store created 0700:
`~/.dreamcontext/memory-bench/` by default, or `$MEMORY_BENCH_STORE`. It holds:

| path | what |
|---|---|
| `brains.json` | the brain registry: key -> `{ project, label, olcum?, member?, docRuns? }` (project path, neutral label, earlier-measurement folder, member slug) |
| `cases/*.json` | mined cases |
| `labels.jsonl` | Sonnet labels per (question, text hash) |
| `runs/` | run records (hashes and parsed fields) |
| `cache/` | zero-tool answers, e5 vectors, arm credits |
| `results/` | scores, dups, control, diff, new-only rows |
| `spend.jsonl`, `pins.json` | model spend log, pinned snapshot per brain |

The repo keeps only code, this README, `sides.json` (commits and adapter tables), `d8-weights.json` (numbers) and
`RESULTS.md`. `.gitignore` here guards the store names in case the store is pointed inside the repo. The ownership
guard skips the store when it scans the real `~/.dreamcontext`.

## Add the new side (one command)

```
node $TSX eval/memory-bench/bench.mts add new --tree <commit> [--agent]
```

Builds the source tree at `<commit>` (git archive into /tmp/memory-bench/sides/new), runs `quick` on every brain
in `brains.json`, grades new unit texts, measures duplicates, runs the new-only rows (criteria 4, 9-12, 14;
`--agent` also runs the sleep coordinator itself, Opus, ~2 sleeps per brain) and rewrites RESULTS.md. A side that
lacks a function gets `n/a` on that row (adapter table in `lib/sides.mts`; old and base are n/a on every new-only
row).

## Commands

| command | what |
|---|---|
| `snapshot <brain key> --at now` | frozen copy under /tmp/memory-bench/snapshots (no tmp/, media, secrets; `sanitizeSetupConfig`; fake HOME), reused by content hash; `pins.json` names the pinned one per brain |
| `side <name> --tree <commit\|worktree>` | source tree per side + its adapter table (`sides.json`) |
| `run --side <s> --suite quick\|full [--tag r1] [--brains k] [--sets real,negative,lineage] [--arm <arm>]` | quick = real + negative + lineage turns as the Super, 4 session-start surfaces, every brain (~3 min); full = every set as the three agent kinds (super, child, member; ~6 min per brain). A run may be made in parts (`--brains`, `--sets`, same tag): the parts merge into one record and their minutes add up. Turns go through the side's own `hook user-prompt-submit`, pointed at a loopback route server running the side's `handleRecallPromptPost` (every turn must get a 200) |
| `grade [--run <id>]` | Sonnet labels each (question, text hash) once into `labels.jsonl` (append-only, never sees the side) |
| `score --vs old` | `results/scores.json` + `RESULTS.md` |
| `knownbad --side old [--suite quick\|full] [--brains k] [--only <arms>]` | the doctored-copy and wrapped-route arms on the suite their row is scored on (`titles-only` is derived from the plain runs of that suite; `core-blank` is quick only) |
| `dups [--sides old,base] [--index-only]` | criterion 6: e5 near-twins in the index and per delivered context, Sonnet-labelled; the `plant-twins` arm |
| `zt [--runs ids]` | re-answer criterion 1 from stored session-start texts (3 Haiku samples per text, cached per normalised text; `MEMORY_BENCH_ZT_SET=n` draws the n-th sample set, so each run carries its own answerer noise) |
| `audit-key [--src <side src>]` | after `audit`: drops key questions whose answer is the live state of in-flight work (`dropped: "live"`) and re-checks every durable "not in brain" case on the section-level search's top 8 blocks (`flippedBy: "reaudit-sections"`); writes `cases/key-kind.json`, `cases/key-reaudit.json` |
| `new-only --side <s> [--only 4,9,10,11,12] [--agent]` | the rows that need the new code |
| `mine <real\|negative\|lineage\|lineage-text\|zero-tool\|history\|learnables\|seeded>` | case files under `<store>/cases/` (read-only on the brains) |
| `control` | the owner's last 10 real sleeps per brain (tokens, wall, sub-agents), task lines per sleep, D8 fit -> `d8-weights.json` |
| `diff7668` | the 76 -> 68 replay diff from the earlier rule-layer measurement -> `<store>/results/diff7668.json` |
| `guard [--since ms]` | ownership check: nothing the bench made landed in either real brain or the real ~/.dreamcontext |

## Scoring cells, bands and verdicts

A cell is one brain x one criterion; every cell pools the agent kinds of its runs. Suite per cell: quick for the
stable rows (C1, C6, C7 on the first brain), full for C2, C3, C5, C7 on the second brain and C8. A side's value is
the mean of up to 4 runs; its band is the spread of the two half-means (r1+r2 vs r3+r4; with 2 runs |r1 - r2|).
Run a side until the band is within the tolerance (±2 points; C1 ±0.12 on its 0-6 scale; C6 ±0.02 pairs per
context), at most 4 runs; a cell still over it is "not resolvable" and gets no verdict. Verdict new vs old (both
resolved): better / same (within the tolerance) / worse. Known-bad: the arm's value on old, in the cell's suite,
against old's mean, by the row's stated margin (never loosened); an arm that cannot be told from old makes the
row "blind". RESULTS.md lists every cell's items, runs and band, cost and minutes per suite run (criterion 16:
quick ≤ 5 min and ≤ $3, full ≤ 30 min and ≤ $15; `spend.jsonl` tags each model call with its run).

## Isolation

- Scratch only under `/tmp/memory-bench` (sides, snapshots, work copies, texts); data in the private store;
  nothing in a brain.
- Every process: fake HOME, `DREAMCONTEXT_BRAIN_SYNC=0`, no version check / auto-upgrade / Telegram / dashboard
  autostart, inherited `CLAUDE*`/`DREAMCONTEXT_*`/`GIT_*`/`GH_*` dropped. The prompt hook's dashboard port is the
  bench's own route server (otherwise it would reach the owner's live server).
- `/tmp/memory-bench/bin` is first on PATH: `claude` signs in with the real HOME (keychain) and nothing else;
  `gh`, `curl`, `codex` and git push/fetch/pull/clone/remote are refused.
- Clock pin: a run writes the snapshot's `createdAt` next to its work copy and every side process of that run
  preloads a Date shim (`NODE_OPTIONS=--import <scratch>/bin/clock.mjs`): the side sees the snapshot's moment,
  so time-dependent product text (post-sleep cooldown, recency) is the same on every run. The `claude` shim
  drops it, so model calls keep the real clock.
- The e5 model is mirrored file by file (symlinks) into a fake HOME when needed; nothing is written to the real one.
- After every run the ownership guard checks files changed since the start in both brains and the real
  `~/.dreamcontext` (pruned: claude-accounts, models, the store): any that carries the run's marker
  (`mbench-<sha12>`) or a scratch path fails the run. The owner works live meanwhile, so "unchanged" is never
  asserted.

## Cases (`<store>/cases/`)

real (80, 40 per brain, key question + gold answer, needed files seeded from the earlier measurement's grades),
negative (115 mined value changes asked after the k-th change), lineage (49, rule chains + decision paragraphs
with verbatim evidence), zero-tool (6 questions + gold points per brain), learnables (100, owner-words + Super
handoffs of 14 days, placement gold), seeded-sleep (5 twins, 5 misses, 5 stale, 2 due + 1 not-due checks per
brain), sync (scenarios; 4 implemented, the rest marked pending), known-bad (the eight recipes).
