# Memory gate public slice: the synthetic vault

The fixture for `tests/integration/memory-gate.test.ts` (plan hafiza-en-iyi C8, the public slice).
Everything here is fictional: the store Acme Shop, its owner Kerem Çınar, the paper wholesaler
acme-supplier, the address `example.com`. No owner data, no real project, no real phone number.

- `acme-shop/` the vault the turns run in.
  - `_dream_context/core/`: soul, user, memory, and `RULES.json`: one active `always` project rule (`acmerulesa`).
  - `_dream_context/knowledge/`: four knowledge files, and `patterns/` with two project patterns.
  - `_dream_context/state/`: one task (`gift-wrap-launch`), the setup config and `.connections.json`,
    which connects `acme-supplier` (direction `out`).
  - `claude-skills/`: two project skills. The repo ignores every `.claude/` folder, so the skills are
    kept here and the test copies them to `<copy>/.claude/skills/` (where the prompt hook looks for them).
- `acme-supplier/` the connected project: a small vault whose `fabric-delivery.md` should arrive only on
  a turn that names `acme-supplier`.

The test copies both folders to a temp folder, writes a scratch HOME with a `vaults.json` that registers
the two copies, and runs the branch's own `dist/index.js hook user-prompt-submit` there. Nothing reads
or writes this folder in place.
