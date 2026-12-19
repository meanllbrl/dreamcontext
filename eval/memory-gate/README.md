# The memory gate

Memory is the core of dreamcontext. A release whose memory code changed must not be worse at bringing the
right file, skill and rule to the agent on each turn. The gate is how that rule is enforced, and
`RECEIPT.json` in this folder is its proof.

## What is memory code

Memory code is everything the hook process can run. The roots are the files
`scripts/memory-gate-hash.mjs` lists in `MEMORY_GLOBS`: the prompt hook and sleep commands, the recall
engine and its judge, embeddings, rules delivery and the rule store, patterns, hook delivery, the team
roster, the About-header module and the recall mode resolver. The hash covers those roots plus every
module they import, followed through relative imports to the end, the hook and sleep commands included.
That set covers everything that writes a session-start brief, a prompt turn's text, a sub-agent briefing
or what recall and the judge read. The only way out is the script's frozen `EXCLUDE` list: each entry is a
module that cannot shape a hook turn, with its reason checked against its call sites. The walk stops
there. The **memory hash** is a sha256 over the sorted path and working-tree content of every file in that
set, tracked or untracked. It is the hash of the tree that gets built and packed, whether committed or
not. That script is the only place the hash is computed. A new import anywhere in the set is hashed as
soon as it is written. A second drift test fails when a source file that imports the recall engine is
neither in the set nor on the script's `IGNORE` list.

## The receipt

`RECEIPT.json` is written by the private exam's gate. Run it as
`dreamcontext builder heavy --detach -- npx vite-node --script scripts/memory-eval/bench/gate.ts --candidate . --confirm`
and follow it with `dreamcontext builder heavy --wait <id>` (without `--confirm` it only prints the
estimate). It takes about an hour; the gate declares its own 150-minute ceiling in its head, and a run
cut off anyway resumes from `<store>/gate-journal/` when the same command is run again on the same
commit (the receipt's `spendUsd` then counts the last start only). It is written on the owner's Mac, which holds the exam store
(`~/.dreamcontext/eval-frozen/bench-202611/`). The gate builds the candidate tree. It then runs the exam's
train-only gate slice against the build the owner runs today, and writes two files:

- a **private receipt** with per-case rows, `receipts/<memoryHash>.json`, kept in the store and never in the repo;
- the **public receipt**, this folder's `RECEIPT.json`. It has a closed key set: `memoryHash`, `commit`,
  `verdict`, `at`, `setSha`, `reference {version, entrySha}`, `digest` (the private receipt's sha256),
  `kinds {<fixed kind name>: {cases, mustArrive, skillNamed, zeroRecall, precision}}` and `spendUsd`. It
  holds only numbers and strings pinned to a pattern each. It contains no vault name, no path and no text.

## The release check

`node scripts/check-memory-gate.mjs` (also `npm run memory:gate`) passes only when all of these hold:

1. `RECEIPT.json` validates.
2. Its verdict is `pass`.
3. Its `memoryHash` equals the memory hash of the working tree being released.
4. On a machine that holds the exam store, the private receipt of that hash exists and its sha256 equals
   `digest`.

It reads no tag and no git history, so a shallow checkout gives the same answer as a full one. Anything else
exits 1 and prints what differs and the command to run.

It runs in three places:

- `prepublishOnly`, after the build. `npm publish` packs the working tree, and the hash is of the working
  tree, so an uncommitted edit to a memory file fails.
- `desktop-release.yml`, on every run, because the app bundles the CLI.
- `ci.yml`, on every pull request into `main` and `beta`. On a pull request, CI checks out the merge of
  the branch into its base. If the base moved memory code since the gate ran, the hash differs and the
  gate has to be run again on the merged tree.

## What the gate holds still

A verdict must change only when the code changes what memory delivers. Two inputs used to move by
themselves, and on 1 December they turned a beta red twice for a Super brief line that never reaches the
judge (the judge's input was byte-identical with and without the line):

- **The "needed when" lines.** The judge reads them beside every candidate, and sleep rewrites the live
  store. The gate reads the exam's frozen copy (`<store>/when-lines/`, made by `gate.ts
  --freeze-when-lines`). The freeze names every slice vault, frozen or recorded as having no store, and
  refuses when a vault is missing from the live registry. The gate refuses to run without a freeze or when
  a slice vault is missing from it. The private receipt records its sha (`whenSha`). Re-freezing is a
  deliberate step, never automatic.
- **The judge's sampling.** The judge is a model: on the same input it can answer differently from run to
  run. The gate pins each answer under its input and run index (`<store>/judge-pinned/<set>-<when>/`).
  A later call with the same input in the same run index, from any build or a later gate run, gets that
  answer after the original call's own wall time, so a hook deadline still meets it as live. Run indexes
  keep separate samples, so the spread inside one gate stays, and the judge's retry inside one turn is a
  sample of its own, as live. A failed or timed-out answer is never pinned.

So a change that does not alter what the judge reads gets the same answers and the same verdict, and a
change that does alter it is sampled fresh. Nothing is skipped: every case still runs through the
candidate's own hook, and everything after the judge is computed again. Each row records the sha of every
judge input, argv and prompt (`judgeInputShas`), so a red can be checked at once: same shas as the last pass means the
judge saw nothing new. The limits: an answer pinned before a model update behind the judge's alias stays
pinned until the next freeze or set change; and the tolerance (B's spread in `baseline.json` and the
slice file) was measured with live sampling, so it is wider than the pinned gate's own noise.

## The limit (read this)

- **In CI the public receipt is the only proof, and it can be written by hand.** CI has no exam store, so
  it can only check that the receipt is well formed and names this tree's hash. The **real gate is the
  private receipt** that `prepublishOnly` checks on the owner's Mac. There, a hand-written `RECEIPT.json`
  fails, because no private receipt with that digest exists.
- **Dependency bumps do not change the hash.** `package-lock.json` and the build config are not hashed. A
  dependency bump in the embedding or tokenizer path can change recall without changing the memory hash.
  Run the gate by hand after such a bump.
- **A change in an excluded module does not change the hash.** The modules on `EXCLUDE` in
  `scripts/memory-gate-hash.mjs` are not hashed, and the walk stops at them, so a change in one of them, or
  in a file only they import, leaves the hash as it was. Today there are two: the GitHub app-sharing host
  and the pinned-binary downloader. Each is listed with the call-site check that shows it cannot shape a
  hook turn. Measured on 0.41.23, the walk covers 468 files. Adding an entry needs the same check. When in
  doubt, a module stays hashed, because an extra exam run is cheaper than an unmeasured regression.
- For the installed build used as the reference, the guards against a replay touching the machine are the
  hook's own kill switches and a re-read of the entry file's sha before every run. The recording `npm` that
  the harness puts on PATH only sees an upgrade that runs plain `npm` from PATH.

## The waiver

The one way past a failing check is `DREAMCONTEXT_MEMORY_GATE_WAIVER`, holding **the owner's own words**. **A
waiver needs his word**: no agent sets it on its own judgment.

- **Locally**, the waiver is printed as a red line and must be confirmed by typing `yes` in an
  interactive terminal. With no terminal it is refused.
- **In `desktop-release.yml`**, it comes from the `memory_gate_waiver` dispatch input. The input is mapped
  through `env:` and never pasted into a `run:` line. The waiver is accepted and printed in the run's log.
- Pull requests in `ci.yml` cannot be waived.
