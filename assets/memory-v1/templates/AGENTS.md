## dreamcontext

This project keeps its memory in `_dream_context/` (dreamcontext). The session snapshot and per-prompt recall arrive as context from hooks (`.codex/hooks.json`).

- Before answering a question about the project, look it up: `dreamcontext memory recall "<question>"`. Before work on an area, `dreamcontext guide <path>` prints every rule, decision and pattern for it (e.g. `guide design/ui`, `guide engineering/release`).
- Log progress and decisions to the task you are working on: `dreamcontext tasks log <task> "<what changed and why>"`.
- {{LEARN_WHEN}}: run `dreamcontext learn "<rule>" --scope person|project|person-global|member --paths <event path> --quote "<his exact words>"` in that turn. {{LEARN_CORE}} (`person`: his taste in this project, the default under communication/ and presentation/; `person-global`: how to work with him in general, every project; `project`: a product or code rule for everyone; `member`: a member's own job; `--paths` from design/ engineering/ writing/ communication/ presentation/, nearest leaf; `--always` only for his own explicit always/never). Never stricter than his words. Repeat the receipt's second line verbatim, on every surface. Never write it into Codex's or Claude's own memory files.
- Never write `_dream_context/marketing/.env`; never hand-edit files under `_dream_context/` that the CLI manages (tasks, knowledge index, sleep state).
