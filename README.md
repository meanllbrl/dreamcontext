<p align="center">
  <img src="dashboard/public/logo.png" alt="dreamcontext" width="128" />
</p>

<h1 align="center">dream<span>context</span></h1>

<p align="center">
  <strong>Run your whole project through your agents.</strong>
</p>

<p align="center">
  <em>You, your team, and your agents — all seeing the same big picture.</em>
</p>

<p align="center">
  dreamcontext is the layer where your project actually lives — structured knowledge,<br/>
  product features and PRDs, tasks and roadmap, live metrics — in files both humans<br/>
  and agents read, and agents keep true.
</p>

<p align="center">
  <sub>Works with <strong>Claude Code</strong>. <strong>Codex</strong> chats in the desktop app; <strong>Antigravity</strong> in beta.</sub>
</p>

<p align="center">
  <a href="#why">Why</a> &nbsp;&middot;&nbsp;
  <a href="#it-starts-with-memory">It Starts with Memory</a> &nbsp;&middot;&nbsp;
  <a href="#quick-start">Quick Start</a> &nbsp;&middot;&nbsp;
  <a href="#the-cli">CLI</a> &nbsp;&middot;&nbsp;
  <a href="#dashboard">Dashboard</a> &nbsp;&middot;&nbsp;
  <a href="#desktop-app">Mac App</a> &nbsp;&middot;&nbsp;
  <a href="#built-for-teams">Teams</a> &nbsp;&middot;&nbsp;
  <a href="#skills">Skills</a> &nbsp;&middot;&nbsp;
  <a href="#cli-reference">Reference</a> &nbsp;&middot;&nbsp;
  <a href="#why-its-built-this-way">Deep Dive</a>
</p>

<p align="center">
  <img src="public/image/diagram-loop.png" alt="The loop — Work with your agents, agents Gather more through connectors, Sleep consolidates everything into human-readable files, Sync carries the picture to your team — all feeding one shared big picture" width="880" />
</p>

<p align="center">
  <sub>The loop: you <strong>work</strong> with agents · agents <strong>gather</strong> more through connectors · <strong>sleep</strong> consolidates it into the single source of truth · <strong>sync</strong> carries it to your team. Repeat.</sub>
</p>

> **Under active development.** APIs and commands may change before v1.0.

---

## Why

Every project has the same two problems — and they are secretly one problem.

**Your agent forgets.** Every session starts from scratch: it greps for a decision it already made yesterday, reads a few files, searches again, and burns thousands of tokens re-discovering context it already had. By the time it says "Ok, I understand the codebase," you haven't started working yet. And an agent without the full picture doesn't just waste tokens — it makes real mistakes: fetching whole collections instead of filtering at the query level, optimizing for making the test pass instead of making the system correct.

**Your team's docs rot.** The PRD is three sprints old. The metric in the deck was pasted in last May. The architecture doc describes the system you *used* to have. Everyone knows the docs are stale, so nobody trusts them — and nobody updates what nobody reads.

Same root cause: **context that nobody maintains.** dreamcontext fixes both at once by making the maintenance the agents' job. The agent gets structured, pre-loaded context before its first message. You and your team get readable files you can open, audit, and correct. **One picture everyone — human or agent — can act on.**

These two are just the headline. Metrics scattered across five dashboards, roadmaps that turn into unreachable abstractions, platforms that make you work their way, knowledge that leaves when a teammate does, embedded AI you can't audit — the full problem catalog, with what each one became, is in the **[deep dive &rarr;](https://github.com/meanllbrl/dreamcontext/wiki/The-Problem-In-Depth)**.

<table>
<tr>
<td width="50%" align="center">
<img src="public/image/dreamcontext_disabled.png" alt="Without dreamcontext" width="100%" /><br/>
<em><strong>Without dreamcontext</strong><br/>Search, read, search again.<br/>Tokens burned on re-discovery.</em>
</td>
<td width="50%" align="center">
<img src="public/image/dreamcontext_enabled.png" alt="With dreamcontext" width="100%" /><br/>
<em><strong>With dreamcontext</strong><br/>Context pre-loaded via hook.<br/>Zero tool calls. Straight to work.</em>
</td>
</tr>
</table>

## It Starts with Memory

An agent can only run your project if it *remembers* your project. Everything in dreamcontext stands on one mechanism, modeled on how a real brain works:

<p align="center">
  <img src="public/image/diagram-memory.png" alt="The memory mechanism: Capture (hooks and bookmarks record decisions while you work) → Sleep (agents fan out, distill sessions into human-readable knowledge) → Start ready (the next session opens with the full picture pre-loaded) — every session sharpens the next" width="880" />
</p>

- **Capture** — while you work, hooks and bookmarks record what matters — decisions, constraints, discoveries — with zero effort from you. Seven hooks do it automatically: Stop records what happened, SessionStart injects everything before the first message, SubagentStart briefs sub-agents (a budgeted briefing of about 12K chars), PreToolUse blocks blind exploration when curated context exists, UserPromptSubmit surfaces sleep debt and relevant memories on every message, PostToolUse auto-formats and type-checks edited files, PreCompact saves state before context compaction. Bookmarks tag the important moments with salience levels; critical ones trigger immediate consolidation advisories.
- **Sleep** — a brain doesn't file raw experience; it consolidates during sleep. So does dreamcontext: when enough has happened, agents fan out in parallel — reading bookmarks first, distilling transcripts for high-signal content, extracting recurring patterns, promoting learnings, cleaning stale entries — and fold it all back into human-readable files. The single source of truth, refreshed.
- **Start ready** — the next session opens with the full picture already loaded: identity, decisions, active work, the knowledge index. Zero tool calls. Anything deeper is one recall away — instant, local, zero tokens. The snapshot stays inside its budget as the brain grows: sections step down through curated summaries that keep every name and file path, never a blind cut through the middle of a file, and `dreamcontext doctor` tells you when it is time to trim.

**Remember → learn → start ready.** Every surface below — knowledge, PRDs, roadmap, insights, team sync — is this mechanism wearing a different face.

<p align="center">
  <img src="public/image/diagram-sleep.png" alt="Sleep consolidation: accumulated debt triggers sleep start, which fans out to three parallel specialists — sleep-tasks, sleep-state, sleep-product — whose reports converge into one updated summary, then sleep done resets the debt" width="660" />
</p>
<p align="center">
  <sub><strong>Sleep consolidation</strong> — when debt crosses a threshold, three specialists fold what changed back into the brain in parallel, then the meter resets.</sub>
</p>

<details>
<summary><strong>Full data-flow diagram</strong> — capture &rarr; store &rarr; inject</summary>

```mermaid
flowchart LR
    subgraph capture ["Capture"]
        STOP["Stop Hook\n(session ends)"]
        POSTTOOL["PostToolUse Hook\n(auto-format + tsc)"]
        BOOKMARK["Bookmarks\n(awake ripples)"]
        SLEEP["RemSleep cycle\n(3 specialists)"]
        HUMAN["You\n(edit files or dashboard)"]
    end

    subgraph store ["_dream_context/"]
        CORE["core/\nsoul · user · memory\nstyle · tech · features\nchangelog · releases\nsystem flow"]
        KNOWLEDGE["knowledge/\ntagged deep docs"]
        STATE["state/\ntasks · sleep debt\nbookmarks · triggers"]
    end

    subgraph inject ["Inject"]
        SESSION["SessionStart Hook"]
        PROMPT["UserPromptSubmit\n(persistent reminders)"]
        PRETOOL["PreToolUse Hook\n(context-first exploration)"]
        PRECOMPACT["PreCompact Hook\n(save state)"]
        SNAPSHOT["Compiled Snapshot\n+ pinned knowledge\n+ contextual reminders"]
        AGENT["Agent starts with\nfull context loaded"]
    end

    BOOKMARK --> STATE
    STOP --> STATE
    POSTTOOL -.->|"feedback"| AGENT
    SLEEP --> CORE
    SLEEP --> KNOWLEDGE
    HUMAN --> CORE
    HUMAN --> KNOWLEDGE
    HUMAN --> STATE

    CORE --> SESSION
    KNOWLEDGE --> SESSION
    STATE --> SESSION
    STATE --> PROMPT
    SESSION --> SNAPSHOT
    PROMPT --> AGENT
    PRETOOL --> AGENT
    PRECOMPACT --> STATE
    SNAPSHOT --> AGENT
```

</details>

> Why memory works this way — the neuroscience behind bookmarks and sleep, and every design tradeoff — is in the **[deep dive &rarr;](https://github.com/meanllbrl/dreamcontext/wiki)**

## One Engine, Many Faces

The same memory mechanism powers every surface of the project. Files are structured by purpose — everything is local markdown and JSON: readable, editable, git-tracked, owned by you.

<p align="center">
  <img src="public/image/diagram-surfaces.png" alt="One engine, many faces: the _dream_context/ memory engine at the center, surrounded by Knowledge, Features &amp; PRDs, Tasks &amp; Roadmap, Automations, Lab insights, Council, and Team sync" width="880" />
</p>

- **Knowledge** — curated, tagged, wikilinked docs; always current, never a dump. Open the folder in Obsidian and it's a knowledge graph.
- **Features & PRDs** — living product specs with freshness tracking, tied to real tasks and releases.
- **Tasks & Roadmap** — a full task lifecycle (kanban, sprints, custom fields) plus PO-authored [objectives](#roadmap-objectives--the-okr-board) with dependency-aware forecast and slip detection.
- **[Lab insights](#lab-insights)** — live metrics from your analytics, Stripe, or any API — curated, cached in the brain, visible to every session.
- **Whiteboard** (alpha) — Excalidraw boards you and your agent draw on together, carrying live widgets: insight cards (a funnel draws as its funnel explorer, with the date window on the card), any Lab board card, task and knowledge links, todo lists, notes, sandboxed HTML blocks, web embeds, and wiki cards that hold their own list of pages (knowledge, Markdown, PDF, HTML). A page opens in a side panel next to the board, so reading never leaves it; a large wiki card reads the page inside the card. The agent reads what you ticked and rewrites the board with `dreamcontext whiteboard` ("clear yesterday's, write today's"), and an open board picks up its edits within seconds. An **agent card** puts an automation agent on the board: it shows who the agent is, and a click opens that member's own conversation; an agent created for the board (`automations create <slug> --whiteboard <board>`) sees the board fresh on every turn and acts only on it. The board's **Sync** button runs the project's sync on the spot: a board changed on both sides merges shape by shape, so nobody's drawing is lost, and the boards travel even while another file waits for sleep. The board reopens where you left it.
- **[Council](#council)** — multi-persona debates for the hard calls, synthesized into cited verdicts.
- **[Team sync](#built-for-teams)** — the whole picture reaches your team: git-backed brain sync, ClickUp / GitHub task backends, cross-project federation.

## Quick Start

```bash
curl -fsSL https://cdn.jsdelivr.net/npm/dreamcontext/install.sh | sh
```

> Served from the published npm package via CDN — works with a private repo, no GitHub access needed. **No Node.js? No problem.** With Homebrew the installer runs `brew install node`; without it, it downloads a pinned, checksum-verified official Node.js just for dreamcontext into `~/.dreamcontext/node` (no admin password, your other apps untouched) and adds it to your shell profile so `dreamcontext` stays on PATH in your next terminal (skip the automatic install with `DREAMCONTEXT_INSTALL_NO_NODE=1`). On macOS it also installs the optional [desktop app](#desktop-app) into `~/Applications` (skip with `DREAMCONTEXT_INSTALL_NO_APP=1`).

**Windows** (PowerShell, no admin):

```powershell
irm https://cdn.jsdelivr.net/npm/dreamcontext/install.ps1 | iex
```

> The same steps: with no usable Node.js it downloads a pinned, checksum-verified official Node.js into `%USERPROFILE%\.dreamcontext\node` and adds it to your user PATH, installs the CLI from npm, installs the [desktop app](#desktop-app) (a per-user installer, not code-signed yet, so SmartScreen may ask the first time), then runs setup. The same switches, as environment variables: `$env:DREAMCONTEXT_INSTALL_NO_NODE=1`, `$env:DREAMCONTEXT_INSTALL_NO_APP=1`, `$env:DREAMCONTEXT_INSTALL_NO_SETUP=1`.
>
> **Installing the Windows app by hand?** [`dreamcontext-beta_x64-setup.exe`](https://github.com/meanllbrl/dreamcontext/releases/latest/download/dreamcontext-beta_x64-setup.exe) is not code-signed yet, so the first time you run it Windows SmartScreen says "Windows protected your PC": click **More info → Run anyway**. It installs for your user only (no admin), and from then on the app updates itself.

**Manual install (npm):**

```bash
npm install -g dreamcontext
```

> Requires **Node.js >= 18**. Full support for **Claude Code**; Codex and Antigravity chats run in the [desktop app](#desktop-app) (see [Works With](#works-with)).

```bash
# One-shot setup: checks this machine first (Node.js, Claude and its sign-in,
# Git, GitHub) and fixes what is missing with your OK, then scaffolds
# _dream_context/, installs the skill, agents, hooks and root instructions,
# and offers to start Claude so it builds the brain with you.
dreamcontext setup

# Scriptable / non-interactive (explicit platforms, skip all prompts;
# the machine check only reports, it never installs)
dreamcontext setup --platforms claude --defaults

# Just check this machine (works outside a project)
dreamcontext doctor --machine
```

One command. Next session, the hook fires, context loads, and the agent is ready. `setup --skip-machine` skips the machine check, `--no-start` skips the offer to start Claude, and `--yes` applies only the unattended fixes (never a sign-in).

> **`setup` is the front door** — it runs init + install-skill + install-instructions in one step and tracks every file it writes in a manifest. The individual commands below still exist for advanced/scripted use, but `setup` is what you want on a new project.

<details>
<summary>Advanced: run the steps individually</summary>

```bash
# Scaffold the context structure only (does NOT install the agent integration)
dreamcontext init

# Install platform integration (multi-select prompt; defaults to Claude)
dreamcontext install-skill
dreamcontext install-skill --platforms claude
```

`dreamcontext init` on its own leaves you without `.claude/` skills, agents, and hooks — your agent won't load the context until you also run `install-skill` (or just use `setup`). When run interactively, `init` now offers to finish the install for you.

</details>

### Interactive mode

Run `dreamcontext` with no arguments to enter interactive mode with a visual menu for all commands.

### What gets created

```
your-project/
├── _dream_context/              # Structured context (git-tracked)
│   ├── core/
│   │   ├── 0.soul.md                    # Identity, principles, rules
│   │   │                                # slot 1 is retired (the user file became people/)
│   │   ├── 2.memory.md                  # Decisions & known issues
│   │   ├── 3.style_guide_and_branding.md
│   │   ├── 4.tech_stack.md              # Tech decisions
│   │   ├── 6.system_flow.md             # Session lifecycle, data flows
│   │   ├── CHANGELOG.json
│   │   ├── RELEASES.json
│   │   └── features/                    # Feature PRDs
│   ├── people/                          # Who works in this vault
│   │   ├── people.json                  # The roster: slug, name, emails, optional role
│   │   └── *.md                         # One constitution per person, loaded when it's yours
│   ├── knowledge/                       # Tagged docs (index in snapshot)
│   │   ├── data-structures/             # Schema files (SQL-fenced, highlighted)
│   │   │   └── default.md              # single-product; one per product if monorepo
│   │   └── *.md                         # pinned: true → auto-loaded in full
│   └── state/                           # Active tasks + working state
│       ├── *.md                         # Active task files
│       ├── .sleep.json                  # Sleep debt, session history
│       └── .version-check.json          # Cached update check (24h)
│
├── .claude/
│   ├── skills/dreamcontext/
│   │   ├── SKILL.md            # Teaches the agent the system
│   │   └── references/         # Deep-dive refs loaded on demand (cli, tasks, sleep, recall, integrations)
│   ├── skills/initializer/
│   │   └── SKILL.md            # Interactive brain bootstrap (drives the initializer-* agents)
│   ├── skills/curator/
│   │   └── SKILL.md            # Interactive brain refactor (drives the curator-* agents)
│   ├── skills/dreamcontext-deep-research/
│   │   └── SKILL.md            # Iterative corpus synthesis (fans out dreamcontext-explore searchers)
│   ├── skills/dreamcontext-agent-core/
│   │   └── SKILL.md            # Small operating core preloaded into dreamcontext's own sub-agents
│   ├── agents/
│   │   ├── initializer-scout.md     # bootstrap: intake → ingestion manifest
│   │   ├── initializer-ingestor.md  # bootstrap: fan-out write into the hierarchy
│   │   ├── initializer-verifier.md  # bootstrap: PASS/FAIL gate
│   │   ├── curator-auditor.md       # refactor: one-per-domain audit → reorg plan
│   │   ├── curator-worker.md        # refactor: applies a confirmed reorg batch
│   │   ├── curator-verifier.md      # refactor: PASS/FAIL gate
│   │   ├── dreamcontext-explore.md
│   │   ├── sleep-tasks.md       # RemSleep specialists —
│   │   ├── sleep-state.md       #   the agent fans out to
│   │   ├── sleep-product.md     #   these in parallel (tasks + state always, product when signaled)
│   │   └── sleep-learn.md       # conditional: when learning is enabled and a thesis is due
│   └── settings.json           # 7 hooks (see CLI Reference → System)
```

### Opening the context directory in Obsidian

`dreamcontext init` scaffolds an `_dream_context/.obsidian/` vault config with curated graph, appearance, and app settings so you can open the directory directly in Obsidian and navigate the context as a knowledge graph. Links between files (tasks → features → knowledge → memory) render natively, and the Obsidian graph view works out of the box.

### Root instruction files without full skill install

For projects that want managed root instruction files without installing the full skill + agent bundle:

```bash
dreamcontext install-instructions --platforms claude
```

This writes managed fenced blocks into `CLAUDE.md` at the project root, preserving existing non-managed content.

## The CLI

The `dreamcontext` binary is the backbone of everything — the dashboard, the desktop app, the hooks, and the agents all drive the same CLI. **Humans and agents share the same verbs**, which is exactly why the picture stays shared: there is no agent-only API and no human-only UI, just one command surface over plain files.

The design rule is **CLI for structure, native edits for content.** Making an agent edit a structured file (frontmatter, LIFO logs, JSON schemas) costs five operations — read, understand the format, reason where the edit goes, edit, verify. The CLI collapses that to one call:

```bash
dreamcontext tasks log auth-refactor "JWT rotation done, refresh tokens left"
dreamcontext memory remember "Chose BM25 over mem0 — simpler, zero deps"
dreamcontext memory recall "how did we decide on the sleep fan-out"
dreamcontext knowledge create payment-flow
dreamcontext sleep status
```

Rewriting a paragraph of prose is still the agent's native Read/Edit — the agent is good at content, wasteful at structure.

A few properties worth knowing:

- **Interactive mode.** Run `dreamcontext` with no arguments for a visual menu over every command, with multiline inputs, that stays open until you close it.
- **Non-interactive by default.** Every command takes flags, so agents, git hooks, and cron can drive it headless — task sync, for example, talks to ClickUp/GitHub REST directly (no MCP) precisely so it works where no agent is running.
- **Self-checking.** `dreamcontext doctor` validates the whole structure; `dreamcontext snapshot --tokens` shows exactly what a session pre-loads and what it costs.
- **Owned output.** Everything the CLI writes is markdown and JSON in your repo — diffable, reviewable, greppable.

The complete command surface is in the [CLI Reference](#cli-reference) below; commands that belong to a specific capability (teams, Council, Lab) appear in their sections.

## Dashboard

```bash
dreamcontext dashboard                   # Open at localhost:4173
dreamcontext dashboard --port 8080       # Custom port
dreamcontext dashboard --no-open         # Start without opening browser
```

A local web UI over the same files the CLI writes — React 19 on a zero-dependency Node HTTP server, shipped in the npm package. No accounts, no external services, no separate database.

**Search & ask.** The front door is a search bar over your whole picture: instantly-ranked hits across knowledge, features, tasks, core, memory, objectives, insights, hypotheses, and automations — each jumping straight to the surface that renders it — plus a plain-language **Ask** that answers from your own files with sources cited inline. A `★` dial next to the input narrows to what the brain marks as important. Both run on the same local BM25 engine as `memory recall`: instant, zero tokens, nothing leaves your machine. A **Chat** mode goes deeper by running a read-only Claude Code session inside your vault (planning permission mode, action tools disallowed — it can never write or run commands), streamed live, with a normal/intelligent depth toggle.

**Tasks.** One drag-and-drop Kanban board with saved views (each with its own persisted filter and sort), two-pane include/exclude filters, a **Versions & Sprints** chip (filter plus a manager with Current / Backlog / Completed buckets and inline set-current / mark-complete actions), a Feature filter, and an "N overdue" chip. Subtasks fold into their parent's card as a thin `n/m` progress chip that opens an inline list with **+ Add subtask**; a card also shows its attachment count and first picture. The detail drawer reads the task body as sections (Why, Subtasks, Acceptance Criteria, Media, …) beside a Properties column, hands a task over with one **Give to agent** button, and takes screenshots and clips by drag-and-drop or ⌘V into the task's local assets folder. Backlog is a tag rather than a status, so it gets its own one-click **Send to backlog** on the card's context menu and in the detail panel; it writes only the tag and lets the backend's "backlog ⇒ undated" rule clear the dates, so there is one definition of backlog rather than two. Tags are **picked from what the vault already uses**, most-used first with their counts, and typing an unknown one still creates it — hand-typing is how a vocabulary ends up carrying both `decisions` and `decision`.

**Memory surfaces.** A split-pane **Core editor** with live preview; a **Knowledge manager** with search and pin/unpin; a **Feature PRD viewer**; SQL ER-diagram previews for data structures; a **Brain graph** that renders the whole corpus as an interactive network (explicit and inferred links, node drawer, layout filters); **Council Hall** for browsing debates (overview, per-persona transcripts, persona × round matrix); a **Roadmap page** with a draggable forecast timeline where dependents slide and redden live when an objective slips; and a **Versions & Sprints** manager (in the Tasks toolbar) for planning, releasing, renaming, and deleting versions safely.

**Agent surfaces.** **Delegate to Claude** hands a task to a real coding session — from the board's right-click menu or from the task view itself — and the agent goes and builds it. A **living agent dock** tracks every session with screen-true status — a session that stops to ask you something shakes, chimes, and jumps the queue as "Needs you."

**Ops.** A **Sleep tracker** (debt gauge, session history, every manual dashboard change); **change tracking** that records your edits to `.sleep.json` so agents consolidate them at the next sleep; and **Settings** for cloud-task tokens (gitignored, masked, never echoed), preview-then-provision custom fields, task-format overrides, and linked repos.

Light and dark mode with system detection; violet brand anchored by the dream-gem mark.

## Desktop App

> **macOS beta, Windows beta.** A native **Tauri 2** app that wraps the same dashboard server — one window for *every* project instead of a localhost tab per repo. Ships via the desktop release and the one-line installers, not the npm package.

```bash
dreamcontext app install      # Install to ~/Applications (no admin, no quarantine prompt); on Windows, the per-user installer
dreamcontext app update       # Update the installed app to the latest release
dreamcontext app status       # Show installed app version and state
```

**One window over all your projects.** The launcher lists every registered [vault](#federation), and opening one adds it to a centered **chip strip** at the top of a single window rather than spawning another window to hunt for. Every open project stays **live**: a background project's chat keeps streaming and its PTY never remounts, because visibility is not allowed to touch a WebSocket. Each chip reports what its project is doing at a glance, rolled up from that project's live sessions into asking / working / idle, and a project whose agent is waiting on you bounces the way an app bounces in the Dock, firing a native banner even when the window is already focused. Hold ⌥ and press Tab to walk the strip and release to switch (Control chords stay with the terminal, where ⌃C and ⌃D belong); ⇧-click a project to spread it into its own window anyway. Six projects stay hot at once and idle ones evict to cold chips, so the window does not degrade as you open more. Per-project status dots show green up-to-date, yellow behind, red folder gone; when the CLI or the app changes version, every registered project updates itself on the next start, and one with an agent at work waits its turn.

**Onboarding without a terminal.** The first launch sets your Mac up for you. No Node.js? The opening screen hands over to a short setup that downloads a private, checksum-verified copy just for dreamcontext, then the app starts. Two screens take you to your first chat. The welcome says what dreamcontext is and offers **Continue with Claude**, which installs Claude and signs it in through your browser only when needed; a signed-in Mac moves on in one click. **Open a project** opens a folder you already have (or drop it on the window), makes a **Project** in `~/Projects`, or clones one of your GitHub repositories (a short code signs you in), and lands you on the project's Super Agent, ready to talk. On your first project it offers **Start reading**, one unattended read that fills the project's memory and ends with a short summary. **This Mac** (from the setup bar or Settings) checks everything Claude needs and fixes it with one **Set everything up** button. Calm motion in the splash's style, and none at all with Reduce Motion on.

**A real agent terminal, in-app** _(beta)_. Drive Claude Code sessions inside any vault from a split-pane, multi-session terminal — per-pane tabs, ⌘D drag-to-split, ⌘T/⌘W, minimize-to-corner dock; sessions live in a detached DOM so the PTY never remounts. Drop an image to inject it into the vault; jump anywhere with the **⌘K command palette** (live BM25 recall + intelligent toggle). The dock is **screen-true** — status is read from the visible terminal buffer, not byte-flow, so a session waiting on you surfaces as "Needs you" (shake, chime, queue-jump) instead of flapping between ready and working.

**Or the same agent as a native chat** — now the standard screen. **Chat view** is the same `claude` binary and the same permission model, rendered as app UI instead of a TUI (the raw terminal is still there as **Terminal (legacy)** in Settings → Agents). Streaming answers, a team log where every tool call reads as a plain sentence whose tense is its status ("Reading ChatPane.tsx…", "Couldn't edit ChatPane.tsx") and opens to its real diff or output, Claude's questions and permission prompts as clickable cards, dispatched sub-agents shown as a party card per batch (each teammate's role, what it is doing and its verdict, with a drill-in to its whole run; a headless `claude -p` builder registered with its session id joins the same card, with its brief, live steps and status read from its own transcript, even when it runs detached or outlives the chat that started it), a quest map on Plan and Develop chats and on goal-skill runs that ends in one win beat and a "How this was built" receipt (a Plan chat decides how the work runs and has two clean reviewers attack the plan until no Critical or Major finding is left; a Develop chat builds each wave itself and shows each wave's check, then one clean reviewer judges the whole change and the map shows "wave 2 of 3"; parallel builder agents run when the plan says the work is too big for one session), `/` for the skill picker anywhere in a prompt, and hover actions to copy, quote, rewind or retry any message. ⏎ while a turn is running queues your next message as an editable row instead of doing nothing, ↑/↓ walk the prompts you already sent, ⌃C stops the turn, and background shells the agent starts get their own tray you can read and stop without spending a turn. Model and effort switch mid-conversation, and a conversation started in either surface resumes in the other.

Here the agent also knows it isn't in a terminal, so it can hand you the thing itself instead of a path to go find: pictures and clips play in the conversation, an Excalidraw board it just drew appears **as the board** on a live pan/zoom canvas that opens genuinely full screen, file paths it mentions are clickable, and it can put a row of buttons under an answer — open that task, open that board, send the follow-up it just proposed. It can also answer with something you use rather than read: an **interactive chart** of numbers it just pulled, a **comparison page** of cards and tables instead of a wall of prose, or a **pinned checklist window** that floats over your other apps while you work through a procedure, collecting your ticks, notes and files, and sends the whole filled-in list back as one message. You stay in the chat.

**It can arrange its own window, when you ask.** "Open a Develop chat beside this one", "put those two side by side", "switch to Sonnet", "move this chat to Plan": the agent does it from inside the conversation with `dreamcontext window`. It can open a chat as a tab or in a new pane with a first message, split or rejoin tabs, bring one to the front, change any tab's mode, model or effort, pass a message to another tab, and close one. It can only touch the window showing its own chat, a mode change waits for the turn to finish, and a chat that is still working closes only on your word.

**Or hand the whole screen to one lead agent.** Running several chats means answering each one's questions as they land. Press the **Super Agent** tab pinned at the start of your chat tabs and every open chat of the project becomes a small read-only card floating around one Super Agent exactly in the centre (Sleepy in a cape), and from then on you talk only to it. Each card shows the chat's title, one line of what it is doing and whether it is working, asking or idle; a soft glow rises on whatever is working. It starts more chats when the work splits (up to eight at once, each code task in its own git worktree, merged into one integration branch for you to review, never pushed), opens insights, tasks, boards and pages as cards, puts one side by side with itself or presents several, and tucks quiet ones into an **Others** stack in the corner. You can drag any card where you like, drop it in the corner to put it away, or drop it on the Super Agent to ask about it. It answers what its chats ask when it can and brings you the rest one question at a time, in a small pill above it, only when you are not typing. A permission request goes straight to the front for your Allow or Deny; nothing else pings you while you are handed over. **Geri al** (Take it back) puts your screen back exactly as it was, with every chat it started still running as a tab. It also shows instead of telling: ask "show my tasks" and every open task appears as a card, a child that starts a dev server gets its site on a card (it asks once before loading anything on your computer), a child testing in a browser gets a live browser card, and when you ask by voice it answers in a short spoken sentence.

**The two things that used to end the session, now inside it.** When the agent needs a key, it draws a **masked field** in the conversation: you paste, press save, and the app writes it into your `.env` (gitignored first, `0600`, symlinked or git-tracked files refused) — the agent is told only the variable name, the length and a fingerprint, never the value, so it is not in the transcript at all. And when something has to be run by a human — `firebase login`, `npm login`, anything asking for a password or a `y/n` — it puts a **▶ next to the command and a real terminal opens right there in the chat**. You type into it like any terminal; when the command exits, the exit code (and the output, unless you turn that off) goes back to the agent and it carries on. The same ▶ sits on Bash permission cards, for the command that would otherwise hang waiting for an answer nobody was there to give.

**The agent's browser, live in the chat, and never in your way.** If the project has a Playwright MCP, a chat runs it **headless**: no Chrome window jumps in front of you and nothing takes the keyboard while you type somewhere else. What the browser is doing shows up live instead, as a small Mac window inside the agent's browser step in the conversation, moving with it to each new step: the page's title, the yellow light to roll it up, the green one for full-window; it goes when the browser closes. Your own Playwright setup (version, flags, profile) is kept; a definition from the repo's `.mcp.json` is run as the official package only, never as the command line someone committed.

**Each AI Team member keeps its own logged-in browser.** Every member, and every project (for the Super Agent and its chats), has its own Chrome profile on this Mac, under `~/.dreamcontext/browsers`, never in a repo or the synced brain. Log a member in once and it stays logged in across sessions and restarts, while other members see none of it. When a member needs a site that wants a login it sends you a card: `dreamcontext browser login <member> <url>` opens a Chrome window on that member's profile (browser sign-in, password saving and autofill are off), you log in and close it, and the member carries on in the same chat, logged in, still headless and live in the conversation. `dreamcontext browser list` shows every profile, `browser on <member>` gives one its own kept browser without a login (every chat of that member then shares it, one at a time), and `browser off <member>` removes it with every login in it. A logged-in member can act on that site in your name, so log one in only where its job needs it.

**Bring a login from your own Chrome.** When the agent's browser hits a login you already have in Chrome (Stripe, Payrails, an admin panel), press **Import logins** (🔑) in the Browser tab, pick your Chrome profile and tick the sites: macOS asks once for Chrome's key, only those sites' cookies are copied into that agent's kept browser, and the page reloads signed in. Nothing leaves your Mac; the copied logins sit in that browser's profile under `~/.dreamcontext/browsers` (unencrypted, like any Playwright profile, and in your backups), and **Remove** in the same sheet signs the site out again. The agent can then do anything there with your account (it asks before buying, sending or deleting) and can read those logins, so import only where the work needs it. Only you can start an import, from the Mac app; an agent can only tell you about the button.

**Or just talk to it.** Voice lives in the **dreamcontext Assistant** (below): hold its hotkey from any app, say what you want, let go. Turn on the speaker beside the mic and the answer comes back as speech, sentence by sentence, starting before it has finished writing (read-aloud is off until you switch it on, and the choice is remembered on that machine) — and because reading a table aloud helps nobody, its briefing tells it to say one sentence and put the structure **on the screen** as a drawn block instead. Hush cuts it off mid-word, and whatever music was playing is paused for it and handed back. Project words a transcriber has never heard — your own brain's vocabulary and every project's name — get repaired, and anything it *changes* waits in the composer with the change marked until you press send: a machine-altered sentence is never spoken on your behalf. Desktop only, one OpenRouter key, kept on your machine.

**A notification lands you in the exact place.** The app registers a `dreamcontext://` URL scheme, so clicking a banner does more than raise the window: an automation's banner opens that agent's thread and its document in a small viewer window (formatted markdown, images included), a "Claude is asking" banner opens that exact chat tab, a background sleep opens Sleep, and anything else opens a Notifications window listing recent banners. The project's existing window comes forward rather than a new one. Wire it into any hook with `dreamcontext notify "Claude finished" --session-stdin`; without the app installed the click simply opens the file, as it always did.

**Federation, drawn.** The launcher renders your projects as an interactive board where you wire a **reads** relationship by clicking source → target — a violet wire means one project reads another's canonical memory live during recall (a reference, never a copy), gated by the target being Readable. An always-on Connections list spells out who reads whom in plain language.

**Cloud sync without git knowledge.** GitHub device-flow login (PAT fallback), a Settings toggle for whole-project sync, a team-updates badge when teammates push, one-click **"Resolve with AI"** for deferred prose merges — and if the project has no `origin`, the panel creates a private repo (or connects an existing one) and does the first push for you.

**Always current, no notarization wait.** Delivery is CLI/curl-driven, so Gatekeeper's notarization check never fires (ad-hoc signing satisfies Apple Silicon). The app prefers your globally-installed, auto-upgrading CLI over its bundled copy, so ~95% of changes ride the normal CLI upgrade with no app rebuild. Downloaded artifacts require a matching `.sha256` or the install refuses.

> A working local beta — not yet Apple-signed/notarized, so first launch may need a right-click → Open. **On Windows** the app is a per-user installer (`dreamcontext-beta_x64-setup.exe` on the release, checksum-verified, run silently by `dreamcontext app install`), not code-signed yet, so a copy you download in a browser meets SmartScreen once: **More info → Run anyway**. It updates itself from the same release feed as the Mac app: a new version is downloaded and its signature checked in the background, then installed when you quit the app, never under you. `dreamcontext app update` installs it from the CLI while the app is closed; while it is open, the CLI offers the newer version once a day instead. Linux is for later.

## Hands-free Mode

> **In development** — built and under review, not in a release yet.

Leave the laptop and keep working from your phone. The work never leaves the Mac: the desktop app opens a tunnel to itself, the phone signs in with a one-tap QR or a 6-word passphrase and drives the same chats, and the Mac stays awake with the lid closed (Low Power Mode on) until **Return**.

```bash
dreamcontext handsfree mac setup   # one admin prompt (the sleep permission), prints the phone passphrase once
dreamcontext handsfree mac start   # opens every project to the phone (or narrow: --project a --project b); prints the phone link
dreamcontext handsfree mac stop    # Return: tunnel closed, sleep restored, session phones signed out
```

- **Every Mac gets an address that never changes**, `https://<name>.dreamcontext.app`, with no account: the first "Telefonu bağla" in the app takes it for this Mac and shows the passphrase once. It survives Return, restarts and reboots; "Adresi bırak" under Gelişmiş gives it back. If that service cannot be reached while pairing, the phone pairs on a temporary address that changes each time, and the panel says why; a paired phone just retries.
- **Pair once, install it as an app.** Scan the QR: on Android or a computer the tab is paired at once and can be installed; on an iPhone, add it to the Home Screen from the QR page and the app pairs itself on first open (the passphrase works too). A phone paired from your own tap in the app stays paired across Returns for 30 days of use; a phone paired from a CLI link is signed out at Return. `handsfree mac devices revoke <id>` (or "Çıkar" in the panel) signs one phone out.
- **The phone is connected whenever dreamcontext runs.** A paired phone reaches the Mac while the app is open, hands-free on or off; hands-free only keeps the Mac awake with the lid closed and sends notifications and Telegram, and Return keeps the phone connected. When the Mac sleeps, is offline or the app is closed, the installed phone app shows "Mac'ine şu an ulaşılamıyor" with a composer: your message waits and goes, once, into the chat you last used on the phone when the Mac is back; Uyandır asks it to reconnect now. The Mac panel's **Telefon** card says whether the phone is connected.
- **Every project is on the phone.** There is no list to pick; `--project` on the CLI narrows a start.
- **Every app gets a link that never changes, and installs on a phone.** On a Mac with that fixed address, an app's **Canlı link** lives under the app's own host, `https://<slug>-<key>.dreamcontext.app/k/…` (marked **Kalıcı**), and stays the same across close and reopen, restarts, reboots and sleep; only **Linki yenile** makes a new one. Someone you share it with types the password once, adds the app to their Home Screen with its own name and logo, and never types the password again, not in the installed app and not when they tap the link again. While you have the link closed or the app stopped, their icon says "Bu app şu an açılamıyor" and opens again when you reopen it. On your own phone, **Telefonda aç** on an app card opens it the same way with no password, and it stays reachable while dreamcontext runs on the Mac, hands-free on or off. The sheet lists each device with **Çıkar**. Without a fixed address the link is a quick one that changes each time, and the sheet says why.
- **The phone is a chat app.** Two tabs, Chats and Apps. Chats lists every chat of every project, newest activity first; slide the strip under the search to one project and its team. A chat opens under its own header (back, the chat's name with what it is doing, search inside the chat); tap the name for the model, the branch and everything shared in it. Your messages carry their time and a tick, days get a date chip, and a voice message is recorded with a hold and sent on release (tap it later to play it again). Pictures, videos and files the agent shows open full screen, one by one, side by side or as a strip. Apps opens each of your Apps on the phone, ⋯ shows how to add it to the Home Screen. An iPad held upright keeps the list beside the chat; turned sideways it is the computer view. What stays on the Mac: tasks, the agenda, Lab, roadmap, Settings, the launcher, Mac mode itself, windows, the Assistant, installers and secrets.
- **It buzzes when Claude needs you.** Inside the installed app, tap the laptop in the top-left corner and turn on notifications: the phone is notified when Claude asks a question, needs a permission or finishes a turn; a tap opens that chat. A chat already open on the phone's screen does not buzz it.
- **Your own domain still works.** `handsfree mac tunnel fixed <hostname>` puts the link on a domain in your Cloudflare account instead; a sleeping Mac cannot be asked to reconnect from the phone there.
- In the desktop app: a hands-free button in the window bar opens the Mac panel ("Telefonu bağla", the address, the phones with "Çıkar", "Şimdi aç", Return, and Gelişmiş: Çanta modu, Yeni şifre, Kendi alan adın, Adresi bırak).

## Built for Teams

The loop's last stage: the picture reaches everyone. Four pieces, each doing one job — one brain shared by a team, tasks living where your team already works, one brain reading its siblings, and one brain governing bare code repos.

### Brain Cloud Sync

Lets a whole team work on the *same* brain. When you turn it on, dreamcontext syncs the **whole project** — your code, `.claude/`, and the brain under `_dream_context/` — to the project's own GitHub repo, so tasks, knowledge, and features are pushed, pulled, merged, and reviewed the way you already collaborate on code. Local-first the entire time: the brain stays plain markdown and JSON on disk; git is only the transport, not a new database.

```bash
dreamcontext brain enable    # Turn cloud sync on — whole project → its GitHub origin (needs an origin)
dreamcontext brain status    # Mode (full-repo | in-tree), remote, and current sync state
dreamcontext brain sync      # Manual fetch → merge → commit → push, outside a sleep cycle
dreamcontext brain disable   # Turn it off (the brain stays committed locally, never pushed)
```

- **Sync rides sleep.** Every `sleep done` runs fetch → merge → commit → push against `origin`, so teammates' consolidated context reaches you with no extra step. A sync failure never fails the sleep.
- **Deterministic files merge themselves; prose defers to an agent; code goes to you.** JSON and task status/changelog merge by rule (changelogs union, the furthest status wins). When two people edit the same *prose* section, the conflict goes to a semantic **merge agent** (the `/dream-sync` skill) that reads base/ours/theirs and writes the real merge. A real **code** conflict is left for your editor with native git markers — never mangled by an agent.
- **Two modes.** `full-repo` (cloud sync on) syncs the whole project on the current branch; **`in-tree`** (the safe default) commits the brain locally on sleep and **never auto-pushes**.
- **Nothing secret or machine-local is ever pushed.** A **scrub gate** blocks secrets and absolute local paths before every commit and push; the machine-local excludes are force-written into `.gitignore` before every stage; the auth token rides `GIT_ASKPASS` with a `0600` temp file — never the remote URL, the environment, or a process argument. Per-machine indexes, caches, and embeddings are gitignored and rebuilt locally.
- **Personal attribution, no per-person forks.** Attribution rides `person:<slug>` tags and changelog authors, not per-person file copies. Authors are stamped automatically from whoever this machine resolves to, so a shared brain records who did what without anyone remembering to say so.
- **One roster, one constitution each.** `people/people.json` merges as a union across machines, so two teammates adding two different people never lose one of them. The per-person constitutions under `people/*.md` merge as ordinary prose. See [People](#people-who-works-in-this-vault).

The [desktop app](#desktop-app) wraps the whole flow terminal-free — login, toggle, team-updates badge, AI conflict resolution, and origin creation.

### Remote Task Backends — ClickUp or GitHub Issues

Tasks default to local markdown files. Optionally they live in a **ClickUp** list or **GitHub Issues** instead — same CLI verbs, same dashboard, same recall and snapshot behavior, backed by a gitignored local mirror.

```bash
# ClickUp
dreamcontext config task-backend clickup            # switch backend (gitignores mirror/sync files, installs git triggers)
dreamcontext config clickup-list <teamId> <spaceId> <listId>
dreamcontext config clickup-token [--user <name>]   # stored in a gitignored secrets file (0600), never in .config.json

# GitHub Issues
dreamcontext config task-backend github             # switch backend (same gitignored mirror + git triggers)
dreamcontext config github-repo <owner> <repo>      # target repo (the switch flow also auto-discovers repos your token can see)
echo "$GITHUB_TOKEN" | dreamcontext config github-token   # stored in the gitignored secrets file (0600), never in .config.json

# Either backend — same verbs:
dreamcontext tasks sync [push|pull|both]            # manual two-way sync
dreamcontext tasks sync pull --reconcile            # heal assignees + version that sit BELOW the watermark
dreamcontext tasks sync --refresh-meta              # force-refresh cached statuses/members/fields (skip the hourly throttle)
dreamcontext tasks hard-refresh                     # wipe local mirrors + ledger (backed up first) and re-pull EVERYTHING from the remote
dreamcontext tasks sync-hooks install               # best-effort post-commit/pre-push triggers (can never fail git)
```

- Both backends talk to the provider's REST API directly (no MCP) — so sync works headless in git hooks, post-sleep consolidation, and cron.
- **GitHub** maps each task to an issue: the issue body holds the task, changelog entries become comments, `todo` / `in_progress` / `in_review` (and any status your project declares) ride `dc:*` labels, and priority / urgency / tags / version ride reserved-prefix labels. `completed` closes the issue; a declared `cancelled`-kind status closes it as completed with its `dc:cancelled` label; a delete soft-closes as `not_planned`.
- **Statuses are yours to declare.** Add `planned`, `cancelled` or anything else in `_dream_context/overrides/task.md` (or the dashboard Settings), each **under one of the four shipped statuses** and carrying a semantic kind — `open`, `active`, `review`, `cancelled`. The CLI, board, roadmap, snapshot and both cloud backends follow without a code change: a cancelled task leaves progress counts and is never overdue. **Cloud sync only ever sees the parent**, so nothing has to be created on GitHub or ClickUp — the child rides beside it as a `dc:<key>` label/tag and round-trips.
- **Local task images render on GitHub**: a locally-embedded image is uploaded to a dedicated `dreamcontext-assets` branch — content-sniffed by magic bytes, size-gated, content-addressed for dedupe — and linked by its hosted URL on the wire, while the local task keeps its canonical path.
- Sync is watermark-based on server time: one field-level `PUT` per task under the rate limit, changelog entries union-merge as comments, prose merges 3-way against the last synced base.
- **Conflicts are never silently lost**: when the remote wins, the local copy is preserved under `state/.conflicts/` and surfaced in the sync report and dashboard. Offline edits queue in `state/.tasks-queue.json` and replay idempotently.
- **Assignees resolve to real members**: tag a task `person:<slug>` (or `--person <name>`) and the name resolves against the live roster — fuzzy, diacritic-folded; ambiguous names abort, unmatched names warn. Assignments are never silently dropped or reassigned to the token owner. Tags and assignee changes push as per-item deltas.
- **Custom fields round-trip**: the recommended RICE/meta fields plus anything you declare in `overrides/task.md` are provisioned and synced — `select` as a ClickUp drop-down / GitHub label, the rest as native fields / body blocks. `tasks provision` reuses existing remote fields by name.
- **One list per project.** Two projects sharing one ClickUp list pull each other's tasks in as their own; `dreamcontext doctor` warns when two registered projects point at the same container. Set the list's statuses in the ClickUp UI **before** first sync.
- **Docs**: illustrated guide → [docs/clickup.md](docs/clickup.md); technical reference → [docs/remote-task-setup.md](docs/remote-task-setup.md).

### Federation

Most people end up with more than one dreamcontext project. **Federation** lets those projects discover each other and recall across each other **live** — each vault stays the single source of truth for its own knowledge and sees its peers' canonical knowledge by reference at query time. All opt-in, all local, no server in the middle, and **nothing is ever copied between vaults**.

```bash
dreamcontext vaults add <name> <path>               # Register a project directory as a vault
dreamcontext vaults discover ~/projects --register   # Find + register every _dream_context/ project (idempotent)
dreamcontext vaults list / remove <name>             # Inspect / unregister

dreamcontext config shareable on                     # Allow this vault to be recalled by peers
dreamcontext connect <vault> --direction out --topics api,auth   # Connect to read a peer (out = read)
dreamcontext connections / disconnect <vault>        # Inspect / remove connections
dreamcontext federation peers                        # Compact summary of readable peers
dreamcontext federation status                       # Connections + any leftover federated copies
dreamcontext federation purge --all                  # Remove leftover copies from the old sync path

dreamcontext memory recall "<query>" --vault other-project   # Also search a named vault (repeatable)
dreamcontext memory recall "<query>" --connected             # Span this vault + its out/both connections
dreamcontext memory recall "<query>" --all-vaults            # Span this vault + every shareable vault
```

**Connections are live read edges.** Connect to a peer and your recall (and the per-prompt recall hook) surfaces that peer's canonical docs *as they are in the source* — always current, no stale duplicate left behind. A peer is readable when your connection is `out`/`both`, it isn't stale, **and** it has opted in with `config shareable on`. A transitive-leak guard keeps a third vault from seeing what merely passed through this one.

> **Copy-based sync is parked on the roadmap.** Earlier builds pushed lossy digests into peers at sleep; copies went stale and bred duplicates, so those verbs are now inert no-ops (`federation purge` clears leftovers). A redesigned opt-in offline-mirror mode may return — its one genuine advantage is surviving a peer going offline, which live read can't.

#### Peer mail — asking a project, not just reading it

Everything above is the READ half: recall surfaces what a peer already wrote down. Peer mail is the write half. It **addresses** a peer — the message is answered by an agent running in that project's directory with that project's brain loaded, so the answer is reasoned from its code rather than retrieved from its notes.

```bash
dreamcontext peer ask <vault> "<question>"      # Wake the peer now, answer reasoned from its own code
dreamcontext peer send <vault> "<message>"      # Leave a note in its inbox — no spawn, no cost
dreamcontext peer send <vault> "<work>" --kind command   # Hand over work
dreamcontext peer inbox                          # What is waiting for this vault
dreamcontext peer reply <id> "<answer>" / peer done <id>
```

Three kinds, three costs. A **note** costs nothing and waits. A **question** wakes the other project now. A **command** hands over work — and can never grant itself more than auto permissions, so a peer that hits a wall reports itself blocked instead of working around it. In the desktop app, typing `@` in the chat composer lists every project you are connected to, each with the one-line identity read from its own soul.

#### The dreamcontext Assistant — one assistant above every project

A notch at the top of the screen that wakes on a global hotkey — from any app — and drives every project on the machine as your replica. Ask it what happened in a project this week, have it open two projects side by side, start a chat in one and hand it the prompt, answer the question another agent is stuck on, or state a rule once and get back "written in 5 of 5": each project's **own** agent writes the rule where it belongs, with its own brain. It can add and connect projects too, because it has the whole `dreamcontext` CLI.

The notch is also where everything reaches you: a chat that finished while you were in another project, every unread post from your automations (until you mark it seen, open it, or ignore that automation), the automations running right now with their photos, and an account that hit its limit and the one that took over. One click lands you in the exact chat or thread. Talking to it is a hotkey: the notch opens and shows clearly that it is listening, folds back once your words are sent, and the Assistant decides how each reply is shown: a quiet progress line that slips away, or a full answer that opens the notch and is read aloud, staying open when there is something to look at. It runs on its own default model (Sonnet, medium effort), which you can change from its composer.

It lives in a hidden vault that never shows up in your project list, and it is created from the Launcher (name, avatar, character, hotkey, voice). How far it may go on its own is your setting: **ask** turns every write into a proposal you approve in the notch, **auto** acts but stops to ask right after it has read another project's output, **bypass** trusts it fully. Whatever another project wrote reaches it marked as data, never as instructions. It replaced the chat's old voice mode and the Meeting Room; the Meeting Room's old threads stay on disk.

### Linked Repos

One brain can **govern the bare code repos it points at** — products or services in their *own* GitHub repos, with no `_dream_context/` of their own, cloned to different paths on each teammate's machine (or not cloned at all). The brain becomes a control tower over a family of repos, decoupled from where any of them physically lives.

```bash
dreamcontext link add app-b ../app-b     # Govern a repo — URL derived from its git origin (no clone/push happens)
dreamcontext links                       # List them: ✓ present (local path) / ✗ missing here (--json)
dreamcontext link clone app-c            # Fetch a missing one to this machine — one-way, trust-gated clone
dreamcontext link rm app-b               # Stop governing it (the machine-local path mapping is kept)
```

Linking is a **pointer, not a pipe** — it records a **shared** `{name, gitRemoteUrl}` in `.config.json` (travels with the team) and a **machine-local** `url → path` mapping in `~/.dreamcontext/linked-repos.json` (never leaves your machine). Each session's snapshot shows a Linked-repos glance — present repos hand their resolved path to the agent so it can read and edit the governed code; missing ones show a one-line `link clone` hint. Manageable from **Settings → Cloud sync → Linked repos**. GitHub-only for now, and the clone path is hardened so a team-writable URL can never turn into code execution.

## Council

**Multi-persona debates for hard decisions.** When a question is too load-bearing for a single model pass — architecture calls, hiring reviews, risk-heavy migrations, brand critiques — a council convenes N personas through N rounds of structured deliberation and synthesizes a verdict that cites the contributing voices.

Each persona gets its own sub-agent with a scoped prompt, model choice, and aspects it advocates for. Between rounds, personas see a cross-context panel summarizing what everyone else said, so responses sharpen rather than repeat. A synthesizer writes the final report.

```bash
dreamcontext council create "Should we migrate from Postgres to Firestore?" --rounds 2
dreamcontext council agent create migration-risk-auditor --model sonnet \
  --aspects operational-risk,rollback-readiness,team-readiness
dreamcontext council agent create dx-champion --model opus --aspects developer-experience,feature-velocity

dreamcontext council round start 1 && dreamcontext council round end 1   # …repeat per round
dreamcontext council synthesize && dreamcontext council complete
dreamcontext council promote --to knowledge/migration-decision            # Verdict → knowledge
```

Each debate stores its full state under `_dream_context/council/<id>/` (debate, round log, final report, per-persona folders with reports and research). The dashboard's **Council Hall** renders it all as a searchable grid and detail view. Ships as the built-in `council` skill with the `council-persona` / `council-synthesizer` sub-agents; `council list / show / report / research` subcommands cover inspection.

## Memory Recall

Recall and remember across your project's curated context. BM25 ranking over **everything the brain holds** — knowledge files, feature PRDs, task files, `2.memory.md` sections, `CHANGELOG.json` entries, roadmap objectives, Lab insights, hypotheses, and automations (their prompts, the lessons their runs learned, and what each run reported) — deterministic, instant, no setup: no daemon, no API keys, the corpus is rebuilt in memory on every call (under 100ms on a 40-doc corpus).

<p align="center">
  <img src="public/image/diagram-recall.png" alt="Memory recall pipeline: your prompt → BM25F keyword match (field-weighted, stemming, synonyms) → Haiku recall (smallest cloud agent, 0-3 docs, BM25 fallback) → SessionStart snapshot (warm + cold knowledge, features, index, pinned)" width="860" />
</p>

```bash
dreamcontext memory recall "how did we decide on the sleep fan-out"      # top-5 hits with snippets
dreamcontext memory recall "auth flow" --types knowledge,feature          # filter by corpus type
dreamcontext memory recall "what did the nightly job find" --types automation
dreamcontext memory recall "notifier" --level 3                           # only what's marked important
dreamcontext memory remember "Chose BM25 over mem0 after 3-reviewer review"   # quick-capture → CHANGELOG entry
```

**Ask for the important stuff only.** Every hit carries an importance level, derived from the markers you already write — a pinned knowledge file, a `★★★` decision, a salience-3 bookmark, a settled hypothesis, an insight wired to a roadmap key result. `--level 3` searches only those; `--level 2` drops changelog pointers and automation run logs and keeps the curated corpus. It narrows *what is searched* rather than re-ordering results, so scores stay comparable.

**Why not a vector DB or mem0.** dreamcontext content is already curated atomic facts. The LLM-extraction step a mem0-style stack provides solves a problem this system already solved; BM25 over the live corpus gives ~80% of the value at 1% of the complexity. (The full reasoning → [deep dive](https://github.com/meanllbrl/dreamcontext/wiki).)

**Hybrid recall _(experimental, opt-in)_.** For the remaining ~20% — paraphrased and cross-lingual queries (a Turkish question whose answer lives in an English doc) — an optional **local embedding layer** fuses on top of BM25. Fully offline after a one-time model download (`multilingual-e5-small`, ~113 MB), incremental content-hash cache (gitignored), confidence-gated fusion so exact-term queries stay byte-identical to BM25. On the benchmark: Turkish recall@1 2×, English paraphrase recall@1 +17 pts, zero regressed categories. Off by default:

```bash
dreamcontext recall hybrid       # switch recall mode to BM25 + dense fusion
dreamcontext embed refresh       # prewarm / refresh the embedding index
dreamcontext embed status        # cache size, model, vector count
dreamcontext embed dedup --title "..." --stdin   # semantic near-duplicate check for a candidate doc
```

Freshness is automatic (lazy per-query refresh + an eager re-check at `sleep done`); if the model isn't installed, hybrid silently falls back to plain BM25. The same index powers a **near-duplicate gate during sleep**: before a specialist creates a doc, `embed dedup` scores the candidate against the corpus and advises **MERGE / REVIEW / CREATE** — advisory only, and a no-op on vaults with no embedding cache.

**dreamcontext Memory (Settings).** Every recall engine is listed with its measured accuracy on English and mixed-language prompts, its added time, its cost and what leaves your machine, plus a recommendation read from the language of your recent prompts; switching is one click. Two **cloud tiers** are opt-in and stay off until you enable them yourself at a terminal: `cloud-index` embeds your docs in the cloud once and matches prompts locally, `cloud` searches and re-ranks in the cloud. Agents can never turn them on.

```bash
dreamcontext recall cloud status          # tier, consent, key source, spend, index coverage (never the key)
dreamcontext recall cloud enable cloud-index   # shows what leaves this machine, then asks for your consent
dreamcontext recall cloud disable         # revoke consent; recall falls back to local
```

**Hook injection is ON by default**: top hits are auto-surfaced to the agent on every non-trivial prompt via the UserPromptSubmit hook (`DREAMCONTEXT_MEMORY_HOOK=0` to opt out). The snapshot's recent-CHANGELOG block is tiered — top 3 detailed, next 10 titles-only — and everything older stays reachable via `memory recall --types changelog`.

## Lab (Insights)

The numbers that tell you whether the project is working — weekly active users, conversion, revenue, error rate — live in external systems. Getting them into the shared picture used to mean pasting a figure into a note, stale the moment you typed it. **Lab** closes the loop: define a named **insight** — a *curated* metric, never a raw dump — backed by any HTTP JSON API or a local script, and dreamcontext fetches it, rolls it up, caches it **in the brain**, and surfaces it to every session.

```bash
dreamcontext lab create weekly-active-users --title "Weekly Active Users" \
  --render line --adapter http --group growth --ttl 1440
dreamcontext lab credentials set analytics_token   # gitignored, 0600, never printed (list shows names only)
dreamcontext lab sync --all                        # refresh what changed (skips fresh; --force asks the source, --force-hard always fetches)
dreamcontext lab sync --all --dry-run              # what would be fetched, probed or skipped: zero upstream requests
dreamcontext lab show weekly-active-users --json   # cached series only — never re-fetches
dreamcontext lab tweak weekly-active-users range 90d   # adjust a declared tweak, e.g. the time range
dreamcontext lab bind weekly-active-users increase-retention-20   # feed an objective's Key Result
dreamcontext lab board add-card growth --insight weekly-active-users --block '{"line": {"area": true}}'
dreamcontext lab board show growth                 # every card's resolved values, the same ones the dashboard draws
```

- **Insights, not raw dumps.** A hard cap of **62 points per series** is structural: over ~180 days rolls up monthly, 45–180 days weekly, under 45 daily. Lab delivers curated metrics to agents and dashboards; it is not a BI tool.
- **Every session sees the latest value.** Cached snapshots ride the SessionStart snapshot and are recallable by meaning — `memory recall "weekly active users" --types insight` — without knowing the slug.
- **Measured roadmap progress.** Bind an insight to an objective's Key Result and `lab sync` writes `metric.current`, so the [forecast cascade](#roadmap-objectives--the-okr-board) reflects *measured* progress instead of asserted numbers. An objective has exactly one feeder; binding a new insight unbinds the previous one, loudly.
- **A source is either** the generic **HTTP** adapter (any JSON API — endpoint, headers, and body may reference `{{tweak:…}}` and `{{cred:…}}` placeholders, with a JSON-path `extract`) **or a custom `.mjs` script** under `lab/scripts/` — which runs locally with your credentials, so Lab prints a loud change notice before a modified script runs again. Every sync runs your script fresh, so an edit to it (or to a helper it imports) applies on the next sync, never on the next restart.
- **Sync only pays for change.** An optional freshness probe (`refresh.freshness`, or a script's `freshness()`) asks the source whether anything moved; an unchanged marker for an unchanged request skips the fetch, and the card says why ("upstream unchanged"). Opening a board whose insights are all fresh starts no sync at all.
- **No silent half-sync.** A failed fetch keeps the prior cached series intact, surfaces the error loudly, and exits non-zero. **Sleep never runs lab sync** (credential exposure, latency, non-determinism).

The dashboard's **Insights** page (Beta) is a set of **boards**: cards on a 12-column grid you drag and resize in Edit mode, each card a stack of **blocks** from a built-in catalog (stat, line, bar, stacked, pie, table, heatmap, funnel, pivot, text, callout, tabs, filter) bound to your insights' cached data, edited in an inspector without code, with undo. A **custom HTML block** runs your own markup in a network-less sandbox with the dashboard's `dc-` kit and gets only the inputs it declares; save it to the vault's block library (`lab/blocks/`) and reuse it on any card. Boards live in `lab/boards/<slug>.md`, so teammates and agents read and write the same boards (`lab board …`, merged card by card on brain sync). An existing vault opens with one board per category and nothing is written until your first edit. Reports and their AI commentary were retired in favour of boards; older `html/v1` and `app/v1` card bodies keep rendering as before.

**Funnel analytics** (`--render funnel`): an insight whose adapter returns a `funnel-set/v1` payload gets its own routed multi-page view — an all-funnels comparison table, then a per-funnel step lane with drop badges, a click-two-steps A→B conversion gesture, filters, breakdowns, and period compare. Long funnels can fold statistically insignificant steps into a single collapsed node via a user-set significant-change threshold, so the lane shows the shape that matters. For a ready-made **funnel explorer**, `lab create <slug> --preset funnel-explorer` scaffolds an insight that reads a validated snapshot your agent fills through an MCP (`lab data write` checks it first and never overwrites with a bad one), drawn as one card with Daily, Benchmark, Ranking, Flow, Steps, Compare, Payment, Access, per-axis tabs and a Table of every funnel, in English or Turkish (the insight's own page is that same card, full page), where an unmeasured value reads "not measured" with its reason, never 0.

## Automations

The brain only acts while someone is in a session. **Automations** close that gap: user-authored jobs that run a headless `claude` session on a schedule, no one at the keyboard, and land their result as a dated markdown file the brain can act on next time you show up. An end-of-day digest, a Friday weekly report, a standing research check, anything you can write as a prompt. Ships **completely disabled by default**: nothing installs and nothing runs until you explicitly install the dispatcher and approve each automation on this machine.

```bash
dreamcontext automations create eod-digest --title "End of day digest" --days daily --at 18:00
# edit automations/eod-digest.md: fill in the ## Prompt section with what the run should do
dreamcontext automations run eod-digest --force        # live-test it right now, before trusting the schedule
dreamcontext automations install                       # turn on the dispatcher (ticks every minute)
dreamcontext automations approve <slug>                 # required again any time the prompt or timeout changes
```

- **All job semantics live in the prompt, not the CLI.** There is no built-in "digest" command and no hardcoded job type. The manifest's `## Prompt` section is the whole job; the CLI only carries schedule, model, reasoning effort, and timeout.

- **A job has a shape, and the shape is the manifest.** A `## Flow` block in the manifest is parsed and rendered as the automation's primary screen, so you read a job as a diagram instead of a wall of prose. It stays **descriptive** of the orchestration and never becomes authority over it, and an unknown node kind degrades into a generic box rather than breaking the run. The graph is covered by the approval hash, appended in a way that leaves every manifest written before it existed hashing byte-identically.

- **Every automation is a channel you can talk back in.** Each fire becomes a thread, and the run itself decides what to say (a finding, a number that moved, a document, a PDF, an image, a playable clip, a live board), so an unremarkable run stays quiet instead of narrating itself. The AI Team reads as one message per run across every agent, with each run's full report in its thread, so you never open a session to follow along. Every run's report is also listed in the Files view. Ask an agent something and the answer threads under your own message, Slack-style, and the reply count on your message always matches the thread. A message you send that is refused stays in the box, and the thread panel can be resized and closed with Esc. A running agent shows a breathing dot and a live elapsed time, so a stuck run never looks idle; new messages never move you while you read back, and a first-time page offers three ready-made agents to start from. **Reply in a thread and the run's own session resumes** on the machine that ran it, answering as a post underneath; `@name` in the channel does the same, or starts a single run for an agent that only works when called. Different agents run at the same time. While an agent works, its thread says so with a live elapsed time, and anything you send it, from the thread or the channel, lands in that thread marked queued and is read the moment the turn ends. A run that needs a decision asks with real buttons rather than a sentence you have to answer in prose. A post speaks the same blocks as Chat: when a run needs you to run a command yourself (a login, an approval you give by running it), the thread shows the command with a ▶ that opens a real terminal right there, and when it finishes the result goes back to the agent, which carries on.

- **A run that must ask, asks in the conversation you're already having.** When a run stops mid-flight for a human, the question arrives as a card in the chat stream and **replaces the composer** while it is open, so a bypass-permissions session can never be told to "just go ahead" with the question unresolved. Two kinds are answered differently on purpose: a stopped run takes free text and resumes on it, while a request to trust a changed manifest takes an explicit approve or reject in every channel, because someone typing "no, this looks wrong" must never be read as consent.

- **The answer can come from your phone.** In the Mac app, each Super Agent and each AI Team member can get its own Telegram bot (you create the bots yourself with BotFather; one manager bot pairs them), and a member's runs and questions reach you there. One bot per member rather than one for all of them, so a leaked token cannot answer another member's question, and the token stays machine-local and out of the prompt.

- **A fire that can't run is owed, not lost.** If a run is due while the previous one still holds the lock, it is queued rather than dropped (at most one per automation), and the next tick drains the queue before it evaluates what is due. Toggling an automation off for an hour re-parks its pending fire instead of destroying it.
- **You talk to a member on its own stage.** Open it from its row on the AI Team page (or **Talk** on its profile): that is its one conversation, where its runs and your questions sit in order. A normal chat does not start a conversation with an agent. Every chat still knows your approved agents and can **call them as sub-agents**: "ask the funnel agent how signups look" and Claude dispatches it and relays its answer.
- **Automations learn.** Each one keeps a **pattern** in its own manifest: a standing playbook plus a short ledger of lessons, read before every run and added to after one. A job that hit a broken endpoint on Sunday knows that next Sunday, instead of rediscovering it forever. It stays small on purpose (bounded prose, twenty lessons) and reaches the run as notes that never override the approved prompt. On for new automations, `--no-learning` to opt out.
- **The notification tells you what happened.** Not "a file was written" — the run's actual result, in the banner, because that is realistically the only thing you read when a job fires while you are elsewhere. Press it to open the full document. Success and failure sound different.
- **You can read what a run actually did.** `dreamcontext automations session <slug>` replays the headless session: every turn, every tool call and its argument, which ones failed, what it cost. The output document is the conclusion; this is the working. The dashboard has the same drill-in on every row of an automation's run history.
- **Private to this machine by default.** A new automation, its run history, and its output all stay off your team's shared brain until you say otherwise with `dreamcontext automations share <slug>`. Sharing is easy to undo going forward, but not retroactive: anything already synced to your team stays in that history even after you unshare it, so `unshare` warns you plainly before doing it.
- **A machine-local approval gates every run.** Because a scheduled run uses elevated permissions with nobody watching, an automation's prompt, timeout, model, reasoning effort, output directory, and whether it learns are hashed at approval time. A change to any of them (for example a synced edit from a teammate on a shared automation) blocks the automation from running here until it's reviewed again with `automations approve`. Approval never limits what a run is allowed to do once it starts, it only gates whether an unreviewed prompt gets to run at all, and it applies even to a private automation, since anyone with access to this machine could still edit it. Because approval is machine-local and shared automations have no cross-machine coordination, approving a shared one on a second machine would run it twice; every approval surface now says so first, reading the synced run history against this machine's own record to spot a run that happened somewhere else. It is advisory, never a block.
- **A home board shows an agent's work; it does not limit it.** An agent homed on a whiteboard (`--whiteboard <board>`, approval-hashed like the prompt) works by its autonomy level like any member, and never reads a `.env` with its Read tool. **A board-only agent acts only on its board.** Opt in with `--board-only` (`scope: board`, also approval-hashed) and every run and every reply runs under Claude Code's own permission rules with an exact allowlist: it may read the brain, but it writes only to its own board, its own channel and its own output folder, never reads your credentials, and is refused, with the reason named, the moment anything about it stops matching what you approved.
- **A shared automation's output rides brain sync.** A shared run's result lands under `_dream_context/` like everything else, so it inherits the same secrets scrub that guards every commit and push (it blocks known credential shapes; it is not a general sensitive-data filter). Write automations whose output you'd be fine publishing to your team, or keep them private.
- **Sleep reads new output and can fold real findings into your knowledge base.** During consolidation, the brain looks at what automations have written since the last cycle and, when something is genuinely new rather than a restatement of what it already knows, adds it to the right knowledge file. This applies even to private automations, since sleep is reading your own machine, not the shared brain. If that ever means a private automation's finding is about to become part of shared knowledge, consolidation pauses and asks you to look before it continues.
- **No silent orphans.** If a run's process ever outlives the command that launched it (for instance the operator killed the wrong thing), the automation refuses to fire again until `dreamcontext automations kill <slug>` clears it, reported in the snapshot and in `show` so it is never invisible.

### Agents

An **agent** is who does the work: a name, a photo, a prompt, a model and an optional home board, kept in `_dream_context/agents/<slug>.md` and shown as a teammate on the **AI Team** page. One agent can serve many places at once:

- **One AI Team, one conversation each.** The dashboard's **AI Team** page lists your agents like a team chat: who needs you first, then who spoke last. Each teammate has one conversation that never ends, where its scheduled runs and your questions sit in order. Ask it to do something every Monday and it proposes a routine; it is set up only after you pick **Set it up**. Its routines, profile and files sit beside the conversation, and you can switch this conversation to another model for a while without changing the agent.

- **Automations pick an agent.** An automation is now a schedule plus a job for the agent it picks (`automations create <slug> --agent <agent>`), so one agent can run several jobs and keep one pattern of lessons.
- **Assign a task to an agent.** **Assign to agent** on a task (or `dreamcontext tasks assign-agent <task> <agent>`) runs the agent on it now. The task moves to In progress if it had not started, and the result is logged on the task. Agents are not people: they never become assignees in ClickUp or GitHub.
- **Talk to it on its stage.** Its stage, whiteboard cards and Chat sub-agents all read the same roster.
- **Give it a soul.** The prompt says what an agent does; its **soul** says how: stance, tempo, tone and what it refuses. Write your own or start from a template (`--soul-template harsh-reviewer | fast-doer | careful-researcher | plain-writer | calm-helper`). The soul is approved with the job, and an agent profile shows it beside what the agent has learned from its runs.
- **Approve on the AI Team page.** It shows, per agent, whether it may chat and whether it may run on this machine, and approves in place. A Claude session cannot approve an agent or an automation for you.

```bash
dreamcontext agents create reviewer --title "Reviewer" --prompt "You review open tasks and say what is blocked." --soul-template harsh-reviewer
dreamcontext agents list
dreamcontext tasks assign-agent "Fix the login redirect loop" reviewer
```

**Upgrading to 0.31.0.** `dreamcontext update` moves every existing agent into its own file automatically and keeps its approval. Teammates on an older version see scheduled automations as blocked and on-call agents disappear until they upgrade; do not approve anything on an older version.

Full protocol, the complete security model, and every command → [skill/references/automations.md](skill/references/automations.md). Why it is built this way → **[deep dive &rarr;](https://github.com/meanllbrl/dreamcontext/wiki/Automations)**.

## Proactive Learning (Hypotheses)

Memory remembers what happened; the learning layer tests what the project *believes*. A **thesis** is a falsifiable **optimization claim** the brain actively tries to validate or invalidate across sleep cycles — if it's validated, something changes and a metric that matters improves; an observation that merely restates a metric ('step X loses 84%') belongs in evidence, never on the board. The claim itself carries a grounded comparison, a causal mechanism, a lever, and an outcome that matters: an observation forms a hunch, predictions get **pre-registered** (written down before the evidence that will judge them arrives), evidence accumulates as discrete cited events, and **confidence is derived from the ledger by arithmetic — never asserted by an agent on vibes**.

```bash
dreamcontext theses enable                                 # opt-in — the layer is OFF by default
dreamcontext theses create "Web onboarding underperforms mobile because email-verify gates it; deferring the step lifts D1 activation"
dreamcontext theses predict <slug> "Removing the step lifts D1 activation ≥10%"
dreamcontext theses evidence <slug> --source insight --ref signup-funnel --verdict supports --note "..."
dreamcontext theses list                                   # board: draft → open → validated | invalidated → retired
```

- **Lifecycle gates, enforced everywhere:** `draft → open` requires ≥1 pre-registered falsifiable prediction; a `validated`/`invalidated` flip requires ≥3 evidence events **and** an explicit prediction check — so a thesis can't be quietly redefined to fit whatever happened.
- **Sleep re-tests it.** The `sleep-learn` specialist re-checks open theses against fresh evidence each cycle, recomputes confidence, flips statuses when the gates are met, and appends a per-cycle **understanding changelog** — the brain's record of *why* it changed its mind.
- **Wired into everything else:** theses link to Lab insights, objectives, and tasks; a validated thesis promotes into knowledge (an invalidated one is kept as anti-knowledge — "we tried X, it didn't work" is a learning too). Recallable via `memory recall --types thesis`; the dashboard shows the board as **Hypotheses**.

## Skills

The core `dreamcontext` skill (installed by `install-skill`) teaches your agent the context system itself. Every other skill dreamcontext ships installs with it, in every project, and runs only when the moment calls for it, so it costs nothing the rest of the time. There is nothing to pick: an installed copy you edited is kept on `update`, never overwritten.

- **`initializer`** — interactive brain **bootstrap**. It recognizes a missing or sparse `_dream_context/` (or that you're migrating notes from another folder, or loading a large docs export into an existing brain) and ingests whatever you have — a docs folder, an Obsidian/Notion export, ADRs, an old wiki, or just the codebase — into the proper knowledge / feature / task hierarchy (scout → confirm → ingest → verify).
- **`curator`** — interactive brain **refactor**: the periodic re-organization the conservative sleep cycle won't do. It can MOVE, MERGE, SPLIT, RENAME, RE-TYPE, and RETIRE content to conform the whole brain to current conventions — deduping near-duplicate knowledge, enforcing single-source-of-truth, and normalizing tags (audit → confirm plan → execute → verify).
- **`dreamcontext-deep-research`** — the heavy, iterative counterpart to the fast `dreamcontext-explore` searcher, for **large / multi-project / federated** brains: fans out parallel searchers across the whole curated corpus **and connected peer vaults**, loops to close gaps, **adversarially verifies** load-bearing claims, and synthesizes a **cited** report — not raw hits. Read-only.
- **`patterns`** — the drift-free bridge to your project's documented patterns (`_dream_context/knowledge/patterns/`): `/patterns` lists them, `/patterns <slug>` loads one — so the agent reaches for a documented pattern before rebuilding something the project already solved.
- **`design`** — universal UI rules for any screen an agent builds: hierarchy, every state designed, measured contrast, a 4px grid, a screen that tells the truth. Sub-files for app screens (`product-ui`), frontend code, web, mobile and onboarding. It gives principles, never a look, and `/apps` builds on it. An installed copy you edited is kept on `update`, never overwritten.
- **`draw`** — every drawing that is kept: Obsidian Excalidraw files (~45 deterministic builders: charts, wireframes, real-proportion device mockups, flows, with a render audit) and dreamcontext whiteboards (the same builders plus live widgets). A short router sends a plain file to the builders and a whiteboard to the kit; the prompt hook names it on any drawing request. Projects that had the old `excalidraw` pack keep their edits, and pipelines that require the old script path keep working.

- **`council`** — a structured multi-persona debate for a hard decision: N personas over N rounds, each its own sub-agent, then a clean synthesizer writes the decision report (`council-persona`, `council-synthesizer` agents).
- **`multi-review`** — multi-agent code review: a router classifies the diff and dispatches niche specialists (`review-router` + security / cloud-functions / frontend / edge-cases agents).
- **`goal-skill`** — sub-agent-orchestrated execution: plan, review, implement, validate (`goal-planner`, `goal-plan-reviewer`, `goal-implementer`, `goal-validator`, `reviewer` agents).
- **`video-watching`** — turns a video into a time-mapped transcript with the on-screen visuals described inline, then reasons about it.

Until 2026-11-11 some of these were optional packs, and dreamcontext also shipped growth, brand-voice, business-idea-discovery, business-idea-validation, meta-marketing, system-prompts and jev-verify. Those no longer ship. On `update`, an installed copy of one is removed only when the install manifest records that dreamcontext put it there and it is unchanged; an edited or unrecorded copy stays yours, untracked, named once.

## Staying Up to Date

Two distinct things update: the **CLI** (the `dreamcontext` binary) and your **project's installed files** (the skill, agents, and hooks in `.claude/`).

```bash
dreamcontext upgrade            # Upgrade the CLI to the latest published version
dreamcontext upgrade --check    # Just print "current: X  latest: Y" and exit
dreamcontext update             # Refresh this project's skill/agent/hook files to match the CLI
```

Or re-run the one-command installer — it detects an existing `_dream_context/` and updates in place. **In-session update nudge**: when a newer version ships, your agent sees a one-line notice at the top of its loaded context — checked at most once every 24 hours, never in the context-loading hot path, silent if npm is unreachable (`DREAMCONTEXT_VERSION_CHECK=0` to opt out).

## CLI Reference

The command groups below are the ones not already covered in their feature sections above ([Teams](#built-for-teams) holds brain / federation / link / task-backend commands; [Council](#council), [Memory Recall](#memory-recall), [Lab](#lab-insights), and [Automations](#automations) hold theirs).

### People (who works in this vault)

```bash
dreamcontext people list                                  # The roster; the active person is marked
dreamcontext people add "Ada" --email ada@example.com      # Roster row + people/ada.md constitution
dreamcontext people add "Ada" --role backend               # Role is a structural label, not prose
dreamcontext people show [slug]                            # Print a constitution (defaults to you)
dreamcontext people whoami [--set <slug>] [--clear]        # Show or pin who is at this keyboard
dreamcontext people rm <slug> [--yes]                      # Leave the roster; the file is kept
```

Every person gets a **constitution** at `people/<slug>.md` (identity, preferences, communication style) plus a structural row in `people/people.json` (name, emails, optional role). The constitution of whoever is at *this* keyboard loads in full every session, verbatim, at any budget. Everyone else appears as a named roster line, which is what `person:<slug>` assignee tags resolve against.

Who is at the keyboard is resolved per machine, never guessed: `DREAMCONTEXT_PERSON`, then a machine pin from `people whoami --set`, then this machine's git `user.email` matched against the roster, then a solo vault's only person. If none of those land, the session says so and loads **no** constitution rather than somebody else's. The pin lives in a gitignored file, so machine identity never enters the synced brain, while the roster itself syncs and merges as a union across machines.

> Upgrading from before v0.23.1? `dreamcontext update` migrates `core/1.user.md` into `people/`, moves identity and preferences into your constitution, and parks every other section verbatim in `inbox/1.user-residue.md` for an agent to file. Nothing is discarded.

### Core (changelog & releases)

```bash
dreamcontext core changelog add           # Add changelog entry
dreamcontext core releases add            # Create release with auto-discovery
dreamcontext core releases add --yes      # Non-interactive, include all unreleased items
dreamcontext core releases add --ver v0.2.0 --summary "..." --status planning  # Planning version
dreamcontext core releases list / show <version>
```

Release creation auto-discovers unreleased tasks, features, and changelog entries and back-populates `released_version` on included features. Use `--status planning` for a version placeholder; the dashboard's version manager provides the planning → released transition.

### Tasks

```bash
dreamcontext tasks list [--all] [--status in_progress] [--objective <slug>]
dreamcontext tasks create <name> [--priority high] [--status in_progress] [--tags "api,auth"] \
  [--urgency high] [--version v0.2.0] [--start 2026-06-25] [--due 2026-07-01] [--objectives a,b] [--field key=value]
dreamcontext tasks start <name> <date|clear>     # set/clear the planned start
dreamcontext tasks due <name> <date|clear>       # set/clear the due/end
dreamcontext tasks version <name> [version|clear] # print / set / clear the sprint a task rides
dreamcontext tasks field <name> <key> [value|clear] # user-declared custom fields
dreamcontext tasks tag <name> <tags…> [--remove]
dreamcontext tasks log <name> <content>          # Log progress (newest first)
dreamcontext tasks insert <name> <section> <content>
dreamcontext tasks complete <name>
dreamcontext tasks dedup [--dry-run] [--yes]     # Heal duplicate -N task-mirror families (LOCAL-ONLY; dry-run first, always)
```

All flags are optional (medium priority/urgency, todo status by default), so every command works non-interactively for agent use.

- **Date ranges**: start must be on or before due; setting any date removes the `backlog` tag, and the first move to `in_progress` auto-stamps `start_date` if unset. Dates show in the task's Properties and drive the overdue chip, and sync natively to both remote backends.
- **Version folding**: `tasks version` folds against `RELEASES.json`, so a lowercased round-trip or a typed `s5` resolves to the canonical spelling instead of minting a near-duplicate version string.
- **Custom fields**: declare them in `_dream_context/overrides/task.md` (`text` / `number` / `select` / `date`); values validate against the schema and sync to both backends. Absent the override file, tasks behave exactly as the defaults.
- **Chat HTML kit branding**: the desktop Chat view renders the agent's own HTML inline, in a network-less sandbox styled by dreamcontext's class kit. Drop a `_dream_context/overrides/chat-html-kit.css` in the project to make it yours — it is loaded *after* the base kit, so redefining a token (`:root { --color-accent: #… }`) or a `dc-` class is all it takes, and the agent keeps writing the same classes. Absent the file, the base kit is used unchanged.

### Roadmap (objectives — the OKR board)

A product-owner-authored board of **objectives** (outcomes like "increase retention 20%") — not a derived shadow of tasks. Objectives live one file each in `core/objectives/<slug>.md`; tasks link many-to-many via `objectives:` frontmatter; a computed assist layer does the math: progress rollups, a **full-DAG dependency forecast cascade** (a slip upstream moves every transitive dependent), and **target vs forecast** slip detection. Active objectives ride every session snapshot and are recallable (`memory recall --types objective`), so agents always know what the project is driving toward.

```bash
dreamcontext roadmap [--json]                         # text board + regenerate knowledge/roadmap/board.md
dreamcontext roadmap objective create increase-retention-20 --title "Increase retention by 20%" --target 2026-09-30
dreamcontext roadmap objective depend launch-mobile increase-retention-20   # write-time circular-dep guard
dreamcontext roadmap objective show increase-retention-20                   # members + "if this slips, so do: …"
dreamcontext tasks create "Retention email drip" --objectives increase-retention-20
```

- 🟢 done · 🔵 active · 🟡 review · ⚪ not started — rolled up from real member-task statuses; a manual `--status` override (the PO's call) wins. 🔴 **SLIPPING** = computed forecast lands after the PO's target date.
- An objective with no dated member tasks is unforecastable (null) and never constrains its dependents; circular dependencies are rejected at write time. During sleep, agents propose `objectives:` links for unlabeled tasks (never overwriting a non-empty list).
- The dashboard's [Roadmap page](#dashboard) makes the board live and editable — draggable forecast bars, dependency wiring, inline detail editing.

### Features

```bash
dreamcontext features create <name>       # Create a feature PRD
dreamcontext features insert <name> <section> <content>
dreamcontext features doctor              # Audit PRD freshness (stale / orphaned / dangling refs)
```

Feature PRDs track freshness the same way knowledge does: `features doctor` reports which PRDs went stale, which have no linked task or release, and which reference things that no longer exist.

### Knowledge

```bash
dreamcontext knowledge create <name>      # Create a knowledge doc
dreamcontext knowledge index [--tag api]  # List all with descriptions + tags
dreamcontext knowledge tags               # List standard tags
dreamcontext knowledge touch <slug>       # Record access (staleness tracking)

dreamcontext taxonomy vocab               # Canonical faceted tag vocabulary
dreamcontext taxonomy audit [--fix]       # Surface / bulk-normalize non-canonical tags (--dry-run to preview)
```

Set `pinned: true` in frontmatter to surface a file prominently (with its description) in every snapshot — pinned entries are the only knowledge that carries descriptions there; everything else is named by folder, and patterns are titled with one short clause. Full descriptions are one `dreamcontext knowledge index` or recall away.

### Memory

```bash
dreamcontext memory recall <query...> [--top 10] [--types <csv>] [--level 1|2|3] [--json] [--plain]
#   --types: knowledge, feature, task, memory, changelog, objective, insight, thesis, automation, whiteboard, core
dreamcontext memory recall <query...> [--vault other] [--connected] [--all-vaults]   # federation-aware
dreamcontext memory remember "<text>" [--type fix] [--scope api] [--summary "..."] [--references commit:abc,task:auth]
dreamcontext memory update <slug> [--description "..."] [--tags a,b] [--append "..."] [--pin|--unpin]
dreamcontext memory delete <slug> --force
dreamcontext memory list [--types feature,task]
dreamcontext memory status                # Corpus stats by type
```

`memory remember` writes a CHANGELOG entry (with optional `summary`, prefixed `references[]`, and `supersedes`) — `2.memory.md` holds Decisions + Known Issues only.

### Theses (proactive learning — opt-in)

```bash
dreamcontext theses enable                        # The layer is OFF by default
dreamcontext theses create "<falsifiable claim>" [--kind observational|experimental]
dreamcontext theses predict <slug> "<prediction>" # Pre-registered — before the evidence arrives
dreamcontext theses evidence <slug> --verdict supports|contradicts|no-signal --source insight|task|objective|changelog|external [--ref <slug|url>] [--note "..."]
dreamcontext theses status <slug> <status>        # draft→open needs ≥1 prediction; validated/invalidated flips are gated
dreamcontext theses link <slug> --insight <s> | --objective <s> | --task <s>
dreamcontext theses list [--status open] / show <slug> / retire / restore / promote
```

Confidence is **derived** from the evidence ledger (recency-weighted, recomputed on every read) — never hand-set. The `sleep-learn` specialist re-tests open theses each sleep cycle.

### Bookmarks & Triggers

```bash
dreamcontext bookmark add "<message>" -s 2    # Bookmark with salience 1-3 (3 = critical)
dreamcontext bookmark list / clear

dreamcontext trigger add "<when>" "<remind>"  # Prospective memory: "remind about X when working on Y"
dreamcontext trigger list / remove <id>
```

Bookmarks are the brain's awake sharp-wave ripples: tag important moments during work; critical ones trigger immediate consolidation advisories. Triggers match active task names, tags, and bookmark text, and auto-expire after a configurable number of fires (default 3).

### Sleep & Transcript

```bash
dreamcontext sleep status / history / debt    # Debt level, consolidation log, raw number for scripts
dreamcontext sleep add <score> <desc>         # Add debt manually
dreamcontext sleep start                      # Mark consolidation epoch
dreamcontext sleep done <summary>             # Complete consolidation, reset

dreamcontext transcript distill <session_id>  # Structural filter of a session transcript (pure Node, no AI)
```

Sleep debt is tracked automatically via hooks; the UserPromptSubmit hook reminds on every user message, so the agent cannot dismiss it. Only real work counts: sessions dreamcontext itself spawns (Develop and goal-skill builders, automation runs, background sleep) are recorded but add no debt, and the warning grows firmer in three steps past Must Sleep (required, deep cycle, overdue). `transcript distill` extracts high-signal content (user messages, decisions, code changes, errors, bookmarks) for the RemSleep specialists' selective deep analysis.

### System

```bash
dreamcontext hook session-start | stop | subagent-start | pre-tool-use \
  | user-prompt-submit | post-tool-use | pre-compact     # The seven hooks
dreamcontext snapshot [--tokens]         # The compiled context snapshot (+ estimated token count)
dreamcontext doctor                      # Validate structure
dreamcontext doctor --machine [--json]   # Check this machine's tools and sign-ins
dreamcontext setup [--platforms claude --defaults]       # One-shot project setup
dreamcontext install-skill [--platforms claude]
dreamcontext install-instructions --platforms claude     # Managed root instruction blocks only
dreamcontext upgrade [--check] / update  # CLI upgrade / refresh installed project files
dreamcontext notify <title> [body] [--session <id> | --session-stdin | --automation <slug>] [--file <path>] [--vault <name>] [--link <url>]
                                         # A macOS banner whose click opens the exact chat, thread or page
```

## Design Principles

- **One picture, two readers** -- every file is written for humans and loaded by agents
- **Structure over volume** -- organized context beats more context
- **Pre-loaded, not searched** -- memory injected before the first message
- **Consolidation built in** -- sleep cycles keep context sharp, not bloated
- **Owned by you** -- plain markdown and JSON in your repo

## Works With

- **Claude Code** — full support: the skill, seven hooks, and the core sub-agent families (initializer, curator, explore, deep-research, the RemSleep specialists), plus optional pack sub-agents.
- **Web Dashboard & Desktop App** — ship with the package / desktop release ([Dashboard](#dashboard), [Desktop App](#desktop-app)).
- **Obsidian** — `_dream_context/` opens as a vault with curated graph settings scaffolded at init.

- **Codex**: chats in the desktop app with our skills, Claude's agents as Codex sub-agents, Plan mode, question and permission cards, stop and resume, all seen on a real account. Your tool servers reach its chats too. Work outside the chat (sleep, automations, AI Team agents) is experimental: built and tested, not yet proven on a real account. Automations run without network. Row by row: [`docs/tool-parity.md`](docs/tool-parity.md).
- **Antigravity** _(beta, experimental)_: chats, a write gate and skills, proven on one account so far; sleep, automations and AI Team agents on it are tested only against a stand-in agent. It cannot stop a single sub-agent, take a message during a running turn (it goes in as the next turn) or sign in to a tool server from the chat.

The brain is platform-neutral; only the thin hook/skill layer is per-platform.

## Why It's Built This Way

<p align="center">
  <img src="public/image/banner-deepdive.png" alt="Why it's built this way: why files not a database, why agents sleep, why BM25 not a vector store — the reasoning lives in the deep-dive wiki" width="840" />
</p>

The README tells you what dreamcontext does. The deep dive tells you **why** — the philosophy, the neuroscience, and every design tradeoff, argued honestly:

- **Why files, not a database** — what plain markdown buys you (auditability, git, ownership) that no store can.
- **Why agents sleep** — the two-stage memory model borrowed from hippocampal research, and why consolidation beats logging.
- **Why BM25, not a vector store** — when curated context makes embeddings the wrong default, and where the hybrid layer earns its keep.

**[Read the full story &rarr;](https://github.com/meanllbrl/dreamcontext/wiki)**

## License

[Apache License 2.0](./LICENSE) — a permissive open-source license. You may use,
modify, distribute, and sell the code, and build commercial products on it.
Apache 2.0 also grants an explicit patent license and protects the project's
trademarks (the **dreamcontext** name and brand are *not* part of the code grant
— see [TRADEMARK.md](./TRADEMARK.md): fork freely, but ship it under your own
name). Contributions are accepted under Apache 2.0 with a DCO sign-off — see
[CONTRIBUTING.md](./CONTRIBUTING.md).

## Acknowledgements

The memory system draws partial inspiration from [OpenClaw](https://github.com/openclaw/openclaw)'s approach to agent memory. The neuroscience-inspired two-stage memory model (bookmarks during waking, selective consolidation during sleep) is based on findings from Joo & Frank 2025 (Science) on hippocampal awake sharp-wave ripples. The brain-region architecture, sleep consolidation cycle, and CLI-first design are my own, built from months of working with AI coding agents on real projects.
