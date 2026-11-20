# The memory gate

Memory is the core of dreamcontext. A release whose memory code changed must not be worse at bringing the
right file, skill and rule to the agent on each turn. The gate is how that rule is enforced, and
`RECEIPT.json` in this folder is its proof.

## What is memory code

These are the files `scripts/memory-gate-hash.mjs` lists in `MEMORY_GLOBS`: the prompt hook, the recall
engine and its judge, embeddings, rules delivery and the rule store, patterns, hook delivery, the team
roster, the About-header module and the recall mode resolver. The **memory hash** is a sha256 over the
sorted path and working-tree content of every matching file, tracked or untracked. It is the hash of the
tree that gets built and packed, whether committed or not. That script is the only place the hash is
computed. A drift test fails when a source file that imports the recall engine is neither matched nor on
the script's `IGNORE` list.

## The receipt

`RECEIPT.json` is written by the private exam's gate (`vite-node scripts/memory-eval/bench/gate.ts
--candidate .`). It is written on the owner's Mac, which holds the exam store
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

## The limit (read this)

- **In CI the public receipt is the only proof, and it can be written by hand.** CI has no exam store, so
  it can only check that the receipt is well formed and names this tree's hash. The **real gate is the
  private receipt** that `prepublishOnly` checks on the owner's Mac. There, a hand-written `RECEIPT.json`
  fails, because no private receipt with that digest exists.
- **Dependency bumps do not change the hash.** `package-lock.json` and the build config are not hashed. A
  dependency bump in the embedding or tokenizer path can change recall without changing the memory hash.
  Run the gate by hand after such a bump.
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
