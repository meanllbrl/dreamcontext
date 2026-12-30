/**
 * Automations — shared types and constants. CONTRACT ROOT for the whole
 * subsystem: every other automations module (store, registry, launchd, runner,
 * tick, CLI, server routes) compiles against the exact shapes declared here.
 *
 * Manifests live at `_dream_context/automations/<slug>.md` (flat — unlike Lab's
 * nested `insights/`), cache at `automations/cache/<slug>.json`, output at
 * `automations/output/<slug>/<date>.md`. This file has NO I/O and NO imports
 * beyond the language itself — every downstream module can depend on it
 * without pulling in fs/child_process/etc. That includes the sharing-state
 * predicates near the bottom of this file: they operate on already-read
 * `.gitignore` TEXT, never touch a filesystem themselves, so `store.ts` and
 * `sharing.ts` can both be order-aware without importing each other.
 */

/** Every terminal (and non-terminal-but-recorded) disposition a run can reach.
 *  'orphaned' = a previous run's detached child group is still alive after its
 *  runner died — the automation refuses to spawn again until an operator runs
 *  `automations kill`.
 *  'awaiting-review' = a previous run left a review card nobody has answered —
 *  the automation refuses to spawn again until a human resolves it. Unlike
 *  every other refusal here it is not a fault: it is the scheduler running at
 *  the human's speed instead of the clock's, so a week away comes back as one
 *  owed fire rather than seven identical unreviewed proposals.
 *  'awaiting-approval' = the EXACT TWIN of 'awaiting-review', for the other
 *  gate. The manifest changed since it was last approved, so the run asked the
 *  human about the diff in its own session and exited rather than running an
 *  unapproved prompt. Also not a fault — the human is the bottleneck again —
 *  and it shares the twin's whole discipline: the watermark is NOT advanced, so
 *  the fire is OWED and comes back ONCE when the question is answered, not once
 *  per tick for as long as it goes unanswered.
 *
 *  A run event recorded under this status carries `sessionId: null` ALWAYS. The
 *  approval-question conversation must never become resumable: `resumeWithAnswer`
 *  hardcodes `bypassPermissions`, and at that moment the manifest is by
 *  definition still unapproved — binding that session would let an unapproved
 *  manifest bootstrap its own elevated execution. Null by construction, never
 *  by an omission a future edit could quietly undo. */
export const RUN_STATUSES = [
  'ok',
  'failed',
  'timeout',
  'blocked',
  'deferred',
  'orphaned',
  'awaiting-review',
  'awaiting-approval',
  // A scheduled fire whose condition script said "do not wake" (kosullu-otomasyon): no model
  // turn, no notify, never a failure, never the cache's face. Consecutive rows fold into one.
  'condition-false',
  // A scheduled run that ended cleanly but never said whether its job worked (no `RUN OK` /
  // `RUN FAILED:` line, runner.ts `declaredRunOutcome`): its document publishes, but it is not
  // `ok`. Advances the watermark like `ok` (the child ran); notifies and forwards as its own word.
  'unclear',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/**
 * When does a run have to stop and ask a human before its work takes effect?
 *
 * - `off`     — today's behavior, byte for byte. The run publishes its output,
 *               notifies, and is consumed by sleep with no verdict in between.
 * - `agent`   — the RUN decides, at runtime, whether what it is about to do
 *               warrants a human. It calls `automations propose` and ends; a
 *               run that never proposes publishes exactly as under `off`. This
 *               is the flexible mode, and it matches the feature's stance that
 *               job semantics live in manifest prose, not in hardcoded types.
 * - `output`  — blanket. The runner itself proposes the run's output document
 *               before that document is allowed to become an output document.
 *
 * The distinction that matters: this gates the ARTIFACT, where the sha256
 * approval tripwire gates the CAPABILITY. Approval is answered once and holds
 * forever; a review card is answered every time and holds nothing.
 */
export const REVIEW_MODES = ['off', 'agent', 'output'] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

/**
 * How much an agent decides on its own (owner, 2026-10-24): `balanced` (the default) acts and
 * asks when unsure, `free` decides. It maps to the claude permission mode of every session the
 * agent runs in (`agents/permission.ts`).
 *
 * `ask` is a STORED value only (owner 2026-11-18: "ai team üyeleri ask modunda açılamasın"): no
 * member may run in Ask, so it is no longer choosable (`CHOOSABLE_AGENT_AUTONOMY`) and every
 * reading that decides or shows a level goes through `memberLevel`, which runs it as Balanced.
 * The file keeps its `ask` so its approval hash still matches: rewriting it would re-block every
 * member that was approved at Ask.
 */
export const AGENT_AUTONOMY_LEVELS = ['ask', 'balanced', 'free'] as const;
export type AgentAutonomy = (typeof AGENT_AUTONOMY_LEVELS)[number];
export const DEFAULT_AGENT_AUTONOMY: AgentAutonomy = 'balanced';
/** The refusal for `--autonomy ask` / `autonomy: "ask"`: it explains, it does not just say "invalid". */
export const ASK_NOT_A_LEVEL = 'Ask is not an AI Team level any more: a member runs at least Balanced (it still asks you before a risky step). Choose balanced or free.';
/** The levels an owner can set on a member. Ask is not one: a member's floor is Balanced. */
export const CHOOSABLE_AGENT_AUTONOMY = ['balanced', 'free'] as const;
export type MemberLevel = (typeof CHOOSABLE_AGENT_AUTONOMY)[number];

/** The level a member runs and shows at: `free` stays Free, anything else (a stored `ask`,
 *  absent) is Balanced. The ONE floor every spawn path and every label reads through. */
export function memberLevel(level: AgentAutonomy | null | undefined): MemberLevel {
  return level === 'free' ? 'free' : 'balanced';
}

/** A stored `autonomy:` value, or the default for anything that is not one of the levels. */
export function parseAutonomy(v: unknown): AgentAutonomy {
  return (AGENT_AUTONOMY_LEVELS as readonly unknown[]).includes(v) ? (v as AgentAutonomy) : DEFAULT_AGENT_AUTONOMY;
}

/** Lowercase 3-letter weekday keys, `Date.getDay()`-ordered (0=Sun..6=Sat). */
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Exactly the reasoning-effort levels `claude --effort` accepts — verified
 *  against the real CLI, do not invent others. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/**
 * A model or effort the owner picked for ONE message to an agent (the AI Team's temporary
 * model). It reaches exactly one spawn's argv and nothing else: never the manifest, never the
 * approval hash, never a scheduled fire. A null field keeps the manifest's own value.
 */
export interface SpawnModelOverride {
  model: string | null;
  effort: EffortLevel | null;
  /** A LIGHT job (`super team ask --light`, `light-run.ts`): this spawn runs read-only, in the
   *  envelope `lightRunArgs` builds. Only the Super's verb sets it; never a request body. */
  light?: true;
  /** One job's settings (`super team ask --model`), not a message in the member's conversation:
   *  see `runLeavesNoSession`. Never a request body; the AI Team's temporary model is a message. */
  oneJob?: true;
}

/**
 * One way an automation fires. A schedule is a UNION of slots: the agent is
 * due at every moment any slot names, and a slot is exactly one of four
 * cadences. Every `at` is 24h "HH:MM", machine-local wall-clock.
 *
 * - `weekly`    — `days` (+ optional `everyWeeks`/`anchor` for "every N weeks";
 *                 the anchor is a YYYY-MM-DD in the first fire week).
 * - `monthdays` — day numbers of the month, 1..31, or -1..-31 counted from the
 *                 end (-1 is the last day). A day a month lacks does not fire
 *                 in that month — `31` skips April; `-1` never skips.
 * - `nth`       — the nth weekday of the month, `n` 1..5 or -1..-5 (-1 = last).
 * - `cron`      — a 5-field local-time expression, the escape hatch. It has no
 *                 `at`: the time is inside the expression.
 *
 * Structured fields first, cron second, on purpose: "every 2 weeks" and "last
 * day of the month" are the two things cron itself cannot say, and a YAML
 * field is readable by the person the manifest belongs to.
 */
export type ScheduleSlot =
  | { kind: 'weekly'; days: 'daily' | Weekday[]; at: string; everyWeeks?: number; anchor?: string }
  | { kind: 'monthdays'; monthdays: number[]; at: string }
  | { kind: 'nth'; nth: { weekday: Weekday; n: number }[]; at: string }
  | { kind: 'cron'; cron: string };

/** On disk either the legacy single slot (`schedule: { days, at }`, still
 *  written for a one-slot weekly agent so no manifest changes shape) or
 *  `schedule: { slots: [...] }`. Never approval-hashed: a schedule changes
 *  WHEN a run happens, never what it does. */
export interface Schedule {
  slots: ScheduleSlot[];
}

// ─── The flow graph (the `## Flow` manifest section) ────────────────────────
//
// An automation's ordered graph of `trigger → agent(+connectors) → hitl →
// report`, stored as fenced JSON under `## Flow` in the manifest. One shape,
// three readers: the runner EXECUTES it, the dashboard DRAWS it, and the
// creation-chat agent WRITES it.
//
// "Executes" needs its precise meaning stated here, because the whole security
// story rests on it: a node NEVER spawns a process. A node's registry entry
// contributes a text/state fragment, and those fragments are folded into the
// ONE prompt sent by the ONE existing spawn in `runner.ts`. So the graph is
// DESCRIPTIVE OF ORCHESTRATION, NOT OF AUTHORITY — it decides what the prompt
// says, never what the run is permitted to do. That is what makes an unknown
// node kind safe to pass through instead of fatal (see `kind` below), and it
// is why `config` needs no "UNTRUSTED NOTES" framing the way `## Pattern` does:
// once `flow` is inside the approval hash, a `config` value is exactly as
// reviewed as `prompt` itself. Both are gated by the same human, at the same
// moment, over the same sha256.

/** One node. `config` is opaque to the graph layer and interpreted only by the
 *  node kind's registry entry. */
export interface FlowGraphNode {
  /** `/^[a-z0-9][a-z0-9_-]{0,39}$/`, unique within the graph. */
  id: string;
  /**
   * DELIBERATELY a plain `string`, NOT a closed union — and this is a design
   * decision, not an oversight waiting to be "fixed".
   *
   * The owner's requirement is lego: adding a new MCP-tool / API / chat
   * connector must never require editing a union in this file and recompiling
   * the world. {@link KNOWN_NODE_KINDS} documents what the shipped registry
   * recognises; anything else is LEGAL and renders as an explicitly-unknown
   * node rather than being dropped or rejected.
   *
   * Contrast `dashboard/src/components/lab/chartRegistry.ts`, whose
   * `Record<Render, …>` deliberately will NOT compile without an entry. That is
   * right for charts (a fixed, curated set the dashboard must draw) and wrong
   * here (an open set the user extends).
   */
  kind: string;
  /** ≤80 chars. Absent ⇒ renderers fall back to `kind`. */
  label?: string;
  /** NEVER executed as instruction. See the section comment above. */
  config?: Record<string, unknown>;
}

/** A directed edge. `from`/`to` must reference an existing node id; a dangling
 *  reference drops the edge (lenient read, never a throw). */
export interface FlowGraphEdge {
  from: string;
  to: string;
  /** ≤24 chars, drawn on the wire. */
  label?: string;
}

/** The parsed `## Flow` block. A `version` other than the literal below makes
 *  the whole block read as ABSENT (`null`), never as a partial graph — the same
 *  lenient-degradation contract every other manifest sub-block follows. */
export interface FlowGraph {
  version: 'automation-flow/v1';
  nodes: FlowGraphNode[];
  edges: FlowGraphEdge[];
}

/** The literal `version` a v1 flow block must carry. */
export const FLOW_GRAPH_VERSION = 'automation-flow/v1';

/** The manifest heading the graph lives under, as fenced JSON. Here beside
 *  {@link PATTERN_HEADING} and for the same reason: the store parses and writes
 *  this section, and the CLI names it too, so neither may hold its own copy of
 *  the string. */
export const FLOW_HEADING = 'Flow';

/** `FlowGraphNode.id` — path-safe-ish and short, because it is an anchor a human
 *  writes by hand in `edges[]` and a renderer prints when a label is missing. */
export const FLOW_NODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * The node kinds the shipped registry recognises — DOCUMENTATION, not a
 * constraint. `FlowGraphNode.kind` is `string` on purpose (see above), so an
 * unknown kind is a legal, first-class value: it renders as a visibly
 * unrecognised node and passes through the runner untouched.
 *
 * Both halves of that matter. Dropping an unknown node would make the diagram
 * LIE about what the automation does — the exact failure this redesign exists
 * to fix. Failing the run instead would make every manifest written by a newer
 * dreamcontext dead on arrival on an older one.
 */
export const KNOWN_NODE_KINDS = ['trigger', 'agent', 'hitl', 'report', 'connector', 'branch'] as const;
export type KnownNodeKind = (typeof KNOWN_NODE_KINDS)[number];

/** Bound on `FlowGraph.nodes` — past this the block reads as absent. */
export const FLOW_MAX_NODES = 24;
/** Bound on `FlowGraph.edges`. */
export const FLOW_MAX_EDGES = 48;
/** `FlowGraphNode.label` ceiling; longer labels are truncated on read. */
export const FLOW_LABEL_MAX_CHARS = 80;
/** `FlowGraphEdge.label` ceiling — it is drawn on a wire, not in a paragraph. */
export const FLOW_EDGE_LABEL_MAX_CHARS = 24;

/** A manifest read from `automations/<slug>.md`. Reads are LENIENT (the store
 *  degrades a malformed sub-block rather than throwing); this shape is always
 *  the fully-resolved, defaulted result of a read. */
/**
 * WHEN an automation runs, as a first-class manifest field.
 *
 * `'sched'` is every automation that has ever existed: a wall-clock schedule
 * the dispatcher evaluates every minute. `'call'` is an agent that has
 * NO schedule at all — it runs only when a human asks for it (a manual run
 * now, and from step 4, an @mention). The dispatcher must never fire one.
 *
 * Reads LENIENTLY toward `'sched'`, the opposite direction from `shared`, and
 * for the compatibility reason rather than a safety one: every manifest on
 * disk today predates this field, and every one of them is scheduled. A
 * missing or typo'd value reading as `'call'` would silently stop a working
 * automation — and a stopped run notifies nobody, by design. A typo'd `'call'`
 * that reads as `'sched'` costs nothing either, because such a manifest was
 * written with no schedule and `isDue` refuses a null schedule anyway.
 *
 * IS approval-hashed, but only in the `'call'` direction — see
 * `canonicalApprovalPayload`. The tempting reading is that `mode` belongs with
 * `schedule` and `enabled`, which the payload excludes; that is wrong in the
 * one direction that matters. Those two only ever change WHEN an
 * already-autonomous job fires. `call → sched` changes whether it may fire
 * unattended AT ALL, so an agent approved as "runs only when I ask" must not
 * be able to acquire a schedule through a teammate's synced edit and keep a
 * byte-identical hash. Omitting at `'sched'` means every manifest written
 * before this field existed still hashes exactly as it did, so nothing blocks
 * on upgrade.
 */
export type AutomationMode = 'sched' | 'call';

export const AUTOMATION_MODES = ['sched', 'call'] as const;

/**
 * What a run target IS. `'automation'` is an automation (an agent plus a job
 * and a schedule), keyed by the automation's slug. `'agent'` is an agent's
 * CALL TARGET (the agent plus its call settings, no schedule), keyed by the
 * agent's slug. Approval reads them differently — see `checkApproval`.
 *
 * Declared here, not in `src/lib/agents/types.ts`, because this file is the
 * contract root and imports nothing; the agents module re-exports it.
 */
export type RunKind = 'automation' | 'agent';

/**
 * What an approval check is FOR. `'run'` executes the target (a run, a resume,
 * a task assignment) and needs a direct grant on this Mac. `'identity'` is a
 * conversation (Chat, card chat, a chat sub-agent) built from the agent's
 * identity alone, which a bound automation's approval may also lend.
 */
export type ApprovalUse = 'run' | 'identity';

/** One automation bound to an agent, as its CURRENT composed hash. Computed by
 *  the store from the files, never read from a file. */
export interface ApprovalBinding {
  slug: string;
  sha256: string;
}

/**
 * What sits at `automations/<slug>.md`, as the approval registry needs to know it:
 *  - `'absent'`      — nothing at the path.
 *  - `'legacy-call'` — a regular file with no `agent:` key whose `mode` is `call`:
 *                      an unsplit on-call agent, i.e. the agent's OWN record.
 *  - `'automation'`  — any other regular file that parses.
 *  - `'unreadable'`  — a symlink, a non-file, unparseable YAML, or an `agent:` key
 *                      that is present but empty, null or not a safe slug.
 */
export type AutomationSlot = 'absent' | 'legacy-call' | 'automation' | 'unreadable';

/** Where an agent's photo lives, contextRoot-relative. One file per slug,
 *  extension derived from the uploaded bytes' magic number — never from a
 *  client-supplied filename. */
export const AUTOMATION_PHOTOS_DIR = 'automations/photos';

/**
 * A tool an automation or agent runs on when it is not Claude: a registered tool's STORED id
 * (plan gemini-esitlik D2, criterion 3), read through the registry (`getAdapter`), so a third
 * adapter can be stored on a manifest. Gemini stays stored as `antigravity`, Codex as `codex`.
 */
export type RunTool = string;

export interface AutomationManifest {
  slug: string;
  id: string;
  title: string;
  /** See {@link AutomationMode}. Never `undefined` on any read path. */
  mode: AutomationMode;
  /** The agent's photo, contextRoot-relative and always under
   *  {@link AUTOMATION_PHOTOS_DIR}. `null` ⇒ render initials.
   *
   *  A stored value is NOT trusted on read: a manifest is a synced markdown
   *  file a teammate (or a hand edit) can put any string in, so every consumer
   *  resolves it through the store's `resolveAutomationPhoto`, which refuses
   *  anything escaping the photos directory and anything that is not on disk.
   *  Refusal degrades to initials, never to an error — a broken photo must not
   *  cost you the agent.
   *
   *  NOT approval-hashed, for the same reason `title` is not: it is how you
   *  recognise the agent, not what the run does. */
  photo: string | null;
  enabled: boolean;
  /** null ⇒ absent or malformed on disk ⇒ this automation is never due, flagged in `list`. */
  schedule: Schedule | null;
  /** Why `schedule` is null when the manifest DID carry one — names the broken
   *  slot ("slot 2: monthdays must be …"). Absent/null when there is no schedule
   *  at all or it parsed. Optional so hand-built manifests (tests) need not set it. */
  scheduleError?: string | null;
  /** Validated against /^[a-z0-9.-]+$/ on write; null ⇒ let `claude` pick its default. */
  model: string | null;
  /** One of EFFORT_LEVELS on write; null ⇒ omit `--effort` entirely and let
   *  `claude` pick its own default. Hashed alongside `model` — both are
   *  execution-envelope levers on an already-approved prompt. */
  effort: EffortLevel | null;
  /** Clamped 1..MAX_TIMEOUT_MINUTES on write. */
  timeoutMinutes: number;
  /** Clamped 1..MAX_CATCHUP_HOURS on write. */
  catchupHours: number;
  /** contextRoot-relative, STRICT SUBDIRECTORY (never the brain root itself,
   *  never escaping it) — enforced by the store's resolveOutputDir. null ⇒
   *  defaults to `automations/output/<slug>/`. */
  outputDir: string | null;
  /** Private by default (only `shared === true` publishes this manifest, its
   *  cache record and its outputs — anything else, including missing or
   *  malformed, reads as private, fail-safe). NOT a hashed field: it changes
   *  WHERE the manifest goes, never what the prompt does, and two machines
   *  may legitimately disagree about local publishing intent. */
  shared: boolean;
  /** Send a desktop notification when a scheduled run finishes, success or
   *  failure. Defaults to TRUE, and reads fail-safe in the OPPOSITE direction
   *  from `shared`: only the literal `false` silences it. An unattended run
   *  nobody is told about is a silent loss, whereas an over-share is a leak, so
   *  the two flags fail toward opposite states on purpose.
   *
   *  NOT a hashed field, same reasoning as `shared`: it changes whether you are
   *  TOLD about a run, never what the run does. */
  notify: boolean;
  /**
   * Does this automation carry a PATTERN — the `## Pattern` section it reads
   * before running and appends to afterwards, so a job gets more accurate the
   * longer it runs?
   *
   * Reads STRICT-TRUE, like `shared` and unlike `notify`, and it is the one
   * flag here that IS approval-hashed. Both follow from the same fact: turning
   * this on widens what the run READS to a file the run itself rewrites, and
   * nothing re-reviews that file's contents (see the approval reference's
   * "does not follow references inside the prompt"). So it must never switch
   * itself on by accident, and a teammate's synced edit switching it on must
   * block until a human re-approves.
   *
   * `create` writes `learning: true` explicitly for new automations, which is
   * why strict-true costs nothing going forward: only a manifest written
   * BEFORE this field existed reads as false, and that is exactly right —
   * its approved hash then stays byte-identical (see canonicalApprovalPayload)
   * so an upgrade never silently blocks a working automation. Opting an old
   * one in is a manifest edit, which re-triggers approval on its own.
   */
  learning: boolean;
  /**
   * Does this automation stop and ask before its work takes effect, and who
   * decides — see {@link ReviewMode}.
   *
   * Reads leniently toward `off`: anything that is not one of REVIEW_MODES
   * (missing, a typo, a boolean) reads as `off`, which is the pre-feature
   * behavior. That is the opposite of how `shared` fails, and deliberately so:
   * `shared`'s unsafe state is "publishes", so it fails closed, whereas a
   * malformed `review` failing CLOSED would mean an automation silently
   * stopping to ask a human who does not know a card exists — for a scheduler,
   * a job that quietly never completes is worse than one that completes
   * unreviewed, and the manifest is right there in `list` to show what it says.
   *
   * IS approval-hashed, in the non-`off` direction (see
   * canonicalApprovalPayload): omitted from the payload when `off` so every
   * manifest written before this field existed keeps its exact hash, included
   * otherwise so a teammate's synced edit can never silently REMOVE the gate.
   */
  review: ReviewMode;
  prompt: string;
  outputInstructions: string;
  /** The `## Pattern` section VERBATIM — what previous runs learned. Written
   *  only by `automations learn`, never by hand-editing during a run, and
   *  injected into the prompt as UNTRUSTED NOTES, never as instructions. */
  pattern: string;
  /**
   * The parsed `## Flow` graph, or null when the manifest has none.
   *
   * `null`, NEVER `undefined`, ON EVERY READ PATH. This is not style — it is
   * the byte-identity guarantee, and getting it wrong is a silent mass-outage:
   * `canonicalApprovalPayload` omits this field from the hashed literal via
   * `m.flow !== null`, and that expression is TRUE for `undefined`. An
   * `undefined` slipping through would therefore serialize a `flow` key for a
   * manifest that has no flow at all, changing the hash of every automation
   * written before this field existed, blocking all of them at once — and a
   * blocked run notifies nobody, by design. Every construction site must state
   * `flow: null` explicitly rather than leaving the property off.
   *
   * A manifest with no `## Flow` section keeps its existing approval untouched
   * and renders a DERIVED graph instead (`deriveFlowFromManifest`), so the
   * upgrade costs no re-approval anywhere.
   */
  flow: FlowGraph | null;
  /**
   * The whiteboard this agent LIVES on (its home board), or null for an
   * ordinary agent. A home-board agent may write only to that board, its own
   * output folder and a per-spawn scratch folder.
   *
   * Read leniently (any non-empty trimmed string is kept, so a hand edit to a
   * bad value still blocks on approval rather than silently unscoping), written
   * strictly (`validateAutomationForWrite` requires a valid whiteboard slug and
   * refuses it together with `outputDir`).
   *
   * IS approval-hashed, and like `flow` it is `null`, never `undefined`, on
   * every read path: the hash omits it when null so every manifest written
   * before this field existed keeps its exact hash.
   */
  whiteboard: string | null;
  /**
   * Which kind of run target this is — see {@link RunKind}. Every manifest read
   * from `automations/<slug>.md` is `'automation'`; only the store composes an
   * agent's call target.
   */
  runKind: RunKind;
  /** The slug of the agent this target runs as. A legacy manifest is its own
   *  agent, so it reads its own slug. NOT approval-hashed (the agent's identity
   *  fields are, one by one). */
  agent: string;
  /** The agent's display name. NOT approval-hashed, like `title`. */
  agentTitle: string;
  /**
   * The automation's `## Job` section: what THIS job asks of its agent, on top
   * of the agent's own prompt. `''` when absent, which is every manifest that
   * exists today and every agent's call target.
   *
   * IS approval-hashed, OMITTED when empty and LAST, for the same byte-identity
   * reason as `flow` and `whiteboard`.
   */
  job: string;
  /**
   * The agent's `## Soul` section: HOW it works (stance, tempo, tone, what it
   * refuses), beside the prompt that says what it does. Identity, so it comes
   * from the agent through `composeRun`, and from the file itself for a legacy
   * manifest. `''` when absent.
   *
   * IS approval-hashed, OMITTED when empty and LAST (after `job`), for the same
   * byte-identity reason as `job`: every manifest that exists today has no soul,
   * so its approved hash stays exactly what it was.
   */
  soul: string;
  /**
   * The agent's autonomy level (identity, from the agent through `composeRun`). Optional so a
   * hand-built manifest reads as the default. IS approval-hashed, OMITTED when `balanced` and
   * LAST (after `soul`), so every manifest that exists today keeps its exact hash: only a move
   * to `ask` or `free` costs a re-approval, and a synced edit to it must block.
   */
  autonomy?: AgentAutonomy;
  /**
   * The MCP tools a light job of this agent may call (`read_tools:`, `light-run.ts`). Identity,
   * through `composeRun`; absent on an agent that names none. Hashed when present: it opens tools.
   */
  readTools?: string[];
  /**
   * `scope: board` in the agent's frontmatter: limit a home-board agent to its board (the old
   * `dontAsk` envelope of `board-scope.ts`). Identity, through `composeRun`; absent (false) on
   * every agent that does not opt in, which then runs under its autonomy level like any member
   * (owner 2026-11-07: a home board is a presentation surface, never a permission scope).
   * IS approval-hashed, OMITTED when false and LAST, so every hash that exists keeps its bytes.
   */
  boardOnly?: boolean;
  /**
   * Other tools this automation may fall back to when every account of its own tool is out of
   * limit (plan r5 §4e). A SHAPE only in Track T W2: no manifest parser reads it and nothing moves
   * a run (the fallback policy is `'never'`), so it is never present today. Hashed when present,
   * so allowing a fallback later re-approves only that automation. The rule that adds the parser
   * adds it to `ApprovalPayloadFields` / `APPROVAL_DIFF_FIELDS` and the review panel with it.
   */
  fallbackTools?: string[];
  /** The tool it runs on when that is not Claude (Track T W4). Hashed: it decides which vendor
   *  sees the prompt and which envelope runs it, so a change re-approves. Absent = Claude. */
  tool?: RunTool;
  /** The Codex account it is pinned to, unhashed (who pays, not what runs). Absent = chosen per
   *  run, by the owner's order and `agentThreshold`. Claude runs keep their chooser. */
  account?: string;
  /**
   * The app this automation belongs to (`app:`, dreamcontext-apps). Its run carries that app's
   * brief. Absent on every automation that is not an app's, so those keep their exact hash:
   * IS approval-hashed, OMITTED when absent and LAST. Only a scheduled job carries it.
   */
  app?: string;
  /**
   * App tools this job may run while nobody watches (`app_tools:`, app-araclari plan r3 §4.2), as
   * `<app>/<tool>`. A changing tool in an unattended run passes only when it is listed here and
   * this exact manifest is approved on this Mac. Approval-hashed, OMITTED when absent and LAST.
   */
  appTools?: string[];
  /**
   * `target: super` (super-rutin plan): the run is a turn of this project's Super session, not a
   * headless process. Absent = headless. Approval-hashed, OMITTED when absent and LAST; stamped
   * only with the owner's or his Super's consent (`ApprovalEntry.consent`).
   */
  target?: AutomationTarget;
  /**
   * `reply:` where the result goes. Headless: only `telegram` means anything (also through the
   * project's Super bot). Super: absent = `auto` (Telegram while he is on Telegram, else the Mac).
   * Approval-hashed when `telegram`/`auto`, OMITTED otherwise and LAST; consent as `target`.
   */
  reply?: AutomationReply;
  /**
   * `post:` (slack-izin-profili D13, C5): where the `ok` summary is ALSO posted besides the owner:
   * `tg-group:<chatId>` (a group bound to the routine's own bot) and/or `slack:<channelId>` (a
   * channel the routine agent's own Slack app is in, slack-uye-botlari). Failures, questions and approvals stay private.
   * Approval-hashed, OMITTED when absent or empty and LAST; consent as `reply: telegram`.
   */
  post?: string[];
  /**
   * The routine's CONDITION (`## Condition`, one fenced `sh` block; kosullu-otomasyon plan C1): a
   * shell script a scheduled fire runs first, with no model. It lives in the file that holds the
   * schedule (a split routine's job file, never the agent file). Normalized (CRLF→LF, trimmed).
   * Approval-hashed, OMITTED when absent and LAST, and runs only under an approval entry whose
   * witness mark equals its sha (`ApprovalEntry.conditionWitnessed`).
   */
  condition?: string;
  /** `condition_wake: false`: wake when the script is NOT true (exit 1). Absent = wake on true.
   *  Hashed after `condition`, only beside one, and part of its witness sha. */
  conditionWake?: false;
  /** Why the condition (or its composed target) cannot run: the target never fires and is never
   *  stamped while this is set. Unhashed (it is derived from hashed fields). */
  conditionError?: string;
  /** Its agent's owner (`owner:`), unhashed; absent on an unstamped file. `checkApproval` returns
   *  `not_owner` FIRST when it is not this machine's login (`agents/owner.ts`). */
  owner?: string;
  /** A routine's own owner, only when it differs from its agent's: a target answers to both. */
  jobOwner?: string;
  /** `'global'` on a GLOBAL agent's call target (D1, `agents/scope.ts`): its approval lives in the
   *  machine registry's `global` bucket, not the project's. Unhashed; absent for a project member. */
  agentScope?: 'global';
  /** For an agent's call target only: every automation bound to the agent, as
   *  its current composed hash. `[]` for an automation. Rule (c) of
   *  `checkApproval` reads it, for an `'identity'` use only. */
  bindings: readonly ApprovalBinding[];
  /**
   * For an agent's call target only: may the agent's legacy record
   * `approvals[<slug>]` be honoured (rule (b))? True exactly when the
   * automation slot is `'absent'` or `'legacy-call'`. Anything not built by the
   * store reads `false`, which fails closed.
   */
  legacyKey: boolean;
  path: string;
  body: string;
}

/**
 * The automation file's OWN fields, after the agent split: the job, its schedule
 * and how its runs behave. The agent's identity (prompt, model, effort, learning,
 * pattern, home board, photo) lives in the agent file and is joined in by
 * `composeRun`.
 */
export interface AutomationJob {
  slug: string;
  id: string;
  title: string;
  /** The agent this automation runs as. */
  agent: string;
  mode: AutomationMode;
  enabled: boolean;
  schedule: Schedule | null;
  scheduleError?: string | null;
  timeoutMinutes: number;
  catchupHours: number;
  outputDir: string | null;
  shared: boolean;
  notify: boolean;
  review: ReviewMode;
  outputInstructions: string;
  /** The `## Job` section, `''` when absent. */
  job: string;
  flow: FlowGraph | null;
  /** The app it belongs to (`app:`), absent otherwise. Hashed, see `AutomationManifest.app`. */
  app?: string;
  /** `app_tools:`, absent otherwise. Hashed, see `AutomationManifest.appTools`. */
  appTools?: string[];
  /** `## Condition`, absent otherwise. Hashed, see `AutomationManifest.condition`. */
  condition?: string;
  /** `condition_wake: false`, absent otherwise. See `AutomationManifest.conditionWake`. */
  conditionWake?: false;
  /** `post:`, absent when empty. Hashed, see `AutomationManifest.post`. */
  post?: string[];
  /** This routine's own `model:` (a cheap model for one small job), absent = the member's. It wins
   *  over the member's in `composeRun`, so it is hashed as the composed `model` already is. */
  model?: string;
  /** This routine's own `effort:`, absent = the member's. Same as `model`. */
  effort?: EffortLevel;
  /** Why the job's own condition section is invalid, absent otherwise. */
  conditionError?: string;
  /** Its creator's login (`owner:`), unhashed; null before the migration stamps it. */
  owner: string | null;
  /** When its owner last wrote it (`updated:`), unhashed. */
  updated: string | null;
  path: string;
  body: string;
}

// ─── Threads: an agent's channel, as append-only synced markdown ────────────
//
// A run becomes a THREAD, rooted at its `system:started` entry. The store lives
// at `automations/threads/<slug>/<YYYY-MM-DD>.md` — one file per slug per DAY,
// which is the granularity the output archive already uses: one file per slug
// grows unbounded and conflicts on every run from two machines, one file per
// run explodes the directory (a 5-minute automation is 288 files a day), and
// per-day bounds a git conflict to one day's file.

/** `system` — the runner's own bookkeeping. `agent` — what the run chose to
 *  say. `user` — a human's reply. A FILE is not a kind: files ride as `files[]`
 *  on an `agent` entry, so there is one less renderer and one less way for a
 *  post and its attachment to drift apart. */
export type ThreadEntryKind = 'system' | 'agent' | 'user';

/** `kind: 'system'` only. Mirrors `RunStatus`'s terminal set plus the two
 *  conversational events a run can reach, plus `skipped`.
 *
 *  `skipped` is TERMINAL and means "this fire never became a run, and here is
 *  why" — blocked on approval, deferred behind the sleep lock, stopped by the
 *  orphan guard. A SCHEDULED fire deliberately writes nothing on those paths
 *  (a still-due automation would otherwise post every five minutes forever);
 *  this event exists for the other caller, a human who typed into the channel
 *  and is owed an answer. One ask, at most one `skipped`.
 *
 *  `routine` is NOT terminal: a conversation turn set up a scheduled automation for its agent
 *  (`automations create --answer`, after the owner pressed the proposal's first choice). The
 *  text names it and when it runs. */
export type ThreadSystemEvent = 'started' | 'ok' | 'unclear' | 'failed' | 'timeout' | 'asked' | 'replied' | 'skipped' | 'routine' | ThreadHandoffEvent;

/** Threads (plan threads C1): a hand-off's state, a `system` entry in a POST's record only. The
 *  owner's act on his own machine, written by the server, never by an agent. `text` is its line. */
export type ThreadHandoffEvent = 'queued' | 'on-it' | 'answered' | 'refused';
export const THREAD_HANDOFF_EVENTS: readonly ThreadHandoffEvent[] = ['queued', 'on-it', 'answered', 'refused'];

/** Threads (C1): what a post is. */
export type ThreadPostKind = 'report' | 'announcement' | 'routine';
export const THREAD_POST_KINDS: readonly ThreadPostKind[] = ['report', 'announcement', 'routine'];
/** A kind agents no longer write (owner, 25 Dec: a post never asks for a yes). An entry stored with
 *  it keeps the word, since its content hash covers it; everything that shows it is an ordinary post. */
export const RETIRED_POST_KIND = 'needs-yes';
/** The kind a post is shown and written with: the retired one, or none, is an ordinary post
 *  (`undefined`); a word that was never a kind is `null`. */
export function postKindOf(raw: unknown): ThreadPostKind | undefined | null {
  if (raw === undefined || raw === null || raw === '' || raw === RETIRED_POST_KIND) return undefined;
  return (THREAD_POST_KINDS as readonly unknown[]).includes(raw) ? raw as ThreadPostKind : null;
}
export type ThreadPostPriority = 'normal' | 'priority';
/** Threads (C1): a post's title, plain text. */
export const THREAD_POST_TITLE_MAX_CHARS = 140;

/** Threads (C1): one hand-off the owner made in a `user` entry under a post. */
export interface ThreadHandoff {
  /** Unique per hand-off; the `system` state entries and the queue item carry it. */
  id: string;
  /** `super:<vault>`, `member:<vault>/<slug>` or `global:<slug>`. */
  target: string;
  intent: 'job' | 'fyi';
  /** A global agent's hand-off: the project it ran in (its target names none), so a follow-up goes
   *  back to the same one. Absent on older entries: the post's own project. */
  project?: string;
}

/** Where an entry came from. Provenance, for the same reason `ReviewChannel`
 *  exists: "the agent said this" and "the runner said this on the agent's
 *  behalf" are different claims and a reader is entitled to tell them apart. */
export type ThreadVia = 'runner' | 'cli' | 'dashboard' | 'chat' | 'assistant' | 'super' | 'app' | 'telegram';

/** One row of a posted summary — a FIGURE that moved, never prose. Deliberately
 *  not a free-form block: a summary the agent can write at any length is a
 *  second body, and the message already has one. */
export interface ThreadSummaryRow {
  key: string;
  value: string;
}

export interface ThreadEntry {
  /** Time-prefixed, sortable, and THE MERGE KEY — see `newThreadEntryId`. A
   *  duplicated id after a git merge is de-duplicated on read. */
  id: string;
  /** The scheduled fire this entry belongs to — `RunEvent.firedAt`. There is no
   *  other run identity in this codebase (`RunEvent` has no `id`), and this is
   *  the thread's root key. */
  runId: string;
  kind: ThreadEntryKind;
  /** `kind: 'system'` only. */
  event?: ThreadSystemEvent;
  /** ISO. DISPLAY ORDER ONLY, never the sort key — two machines' clocks
   *  disagree, and `id` is what survives that. */
  at: string;
  text: string;
  /** Its text is exactly {@link THREAD_TEXT_OLD_MAX} long and whole: written so {@link cut} is never
   *  guessed of it. An older version ignores the field. */
  whole?: true;
  /** Set by the READER, never stored: an older version cut this text when it saved it, and the rest is
   *  gone (`wasCut` in threads.ts). `text` stays as stored, since its hash covers it. */
  cut?: true;
  /** Brain-relative paths only, validated at write. An absolute or escaping
   *  path is rejected before it is stored, never after it is read. */
  files?: string[];
  /** A bounded key/value block on an `agent` entry — at most
   *  {@link THREAD_SUMMARY_MAX_ROWS} rows. ABSENT, never empty: a zero-row
   *  summary is a summary that was not posted, and rendering an empty block
   *  would put a heading over nothing. */
  summary?: ThreadSummaryRow[];
  /** A terminal `ok` entry only: the opening line of the document the run PUBLISHED, plain text,
   *  at most {@link THREAD_RESULT_MAX_CHARS}. The one synced fact that gives a silent run a body
   *  on another machine or after its cache row was evicted. ABSENT on old entries and on a run
   *  that published nothing (a gated document stays behind its gate). */
  result?: string;
  /** `via: 'app'` only: the app the words came from. A `kind: 'user'` entry with this is NEVER
   *  the owner's sentence, on any surface, even when he typed it in the app's own chat. */
  app?: string;
  via: ThreadVia;
  /** A run post's stamp (plan Y3, Z3, AA3): HMAC(per-run key, id + content hash), written by
   *  `automations post` from the run's own child. Only the parent runner can verify it. */
  stamp?: string;
  // ── Threads (plan threads C1). The post fields ride a post's FIRST entry (or a run's first
  //    agent entry from `automations post`); every one is optional and DATA, never an instruction.
  /** Plain text, at most {@link THREAD_POST_TITLE_MAX_CHARS}. */
  title?: string;
  priority?: ThreadPostPriority;
  /** As stored: read it through {@link postKindOf}. */
  postKind?: ThreadPostKind | typeof RETIRED_POST_KIND;
  /** A channel id (C9). Unknown or archived reads as none. */
  channel?: string;
  /** A reply post: the ref (`<vault>:<author>:<postId>`) of the post it answers. */
  replyTo?: string;
  /** The hand-off this entry belongs to (a reply post answering it, a `system` state line). */
  handoff?: string;
  /** A `user` entry under a post: the hand-offs the owner made with it. */
  handoffs?: ThreadHandoff[];
  /** Phone view only, never stored: how many of this entry's hand-offs went to a project not on the
   *  phone (left out of `handoffs`). They reached their target; the phone just cannot show where. */
  handedAway?: number;
  /** A `queued` line whose agent was busy: the first words of what this message waits behind, or ''
   *  when they are not this post's to show. Absent: it starts at once. */
  behind?: string;
  /** A `user` entry: the message's own id (say-once.ts), so the same message sent again after a
   *  server died in the middle finishes this entry's hand-offs instead of making a second one. The window that drew the
   *  message as he sent it knows this copy by it. */
  sayId?: string;
}

/** One run's thread, as a channel list renders it. */
export interface ThreadRunSummary {
  runId: string;
  /** The run's own `system:started`, when it has one. */
  startedAt: string | null;
  /** Terminal system event, or null while the run is still going. */
  status: ThreadSystemEvent | null;
  entryCount: number;
  /** Newest entry in the run — what a channel row previews. */
  lastEntry: ThreadEntry | null;
}

/** Per entry, in a run's thread and in a post: a storage ceiling against abuse, far above any real
 *  message (a long answer with a drawing is about 7,000 characters). What is said is kept WHOLE: a text
 *  over this is REFUSED ({@link threadTextTooLong}), never cut. A place with little room (a banner, a
 *  prompt, Telegram) makes its own short form from the whole text (`threads/post-blocks.ts`). */
export const THREAD_TEXT_MAX_CHARS = 256 * 1024;
/** Where an agent's text was cut, without a word, before 0.50.45. Only to tell such a record apart. */
export const THREAD_TEXT_OLD_MAX = 2000;
/** Why a text is refused: its size, the ceiling, that nothing was saved, and the way out. */
export const threadTextTooLong = (chars: number, max: number = THREAD_TEXT_MAX_CHARS): string =>
  `This text is ${chars} characters; one message holds at most ${max}. Nothing was saved. Shorten it, or attach the long part with --file.`;
/** His own words are never a summary: a 20 minute voice note is about 20,000 characters, and it goes
 *  whole (owner 2026-12-26: a 2:30 note was refused at the agents' cap). The owner ledger's cap. */
export const OWNER_TEXT_MAX_CHARS = 64 * 1024;
/** Hard ceiling on one serialized entry block: the longest text with every character escaped, and its fields. */
export const THREAD_ENTRY_MAX_BYTES = 2 * 1024 * 1024;
/** Per day file. A further append that day is REFUSED with an error, never
 *  dropped silently — a post the agent believes it made is worse than one it
 *  knows it could not. */
export const THREAD_DAY_MAX_ENTRIES = 500;
/** Matches `BINDING_TTL_MS` in session-registry, so a thread never outlives the
 *  session that could resume it. */
export const THREAD_RETENTION_DAYS = 90;
/** Per entry. Four is what a message card can show without becoming a folder. */
export const THREAD_FILES_MAX = 4;

/** Per entry. Six rows is a glance; more is a table, and a table belongs in the
 *  document the post attaches, not in the post. */
export const THREAD_SUMMARY_MAX_ROWS = 6;
/** A label, not a sentence. */
export const THREAD_SUMMARY_KEY_MAX_CHARS = 40;
/** A figure with its unit ("down 4% WoW", "$1,204"), not a paragraph. */
export const THREAD_SUMMARY_VALUE_MAX_CHARS = 120;

/** The marker every entry block opens with. The READER RE-SYNCS ON THIS: an
 *  interleaved append from two processes costs at most one skipped entry
 *  rather than a corrupt file. */
export const THREAD_ENTRY_MARKER = '<!-- dc-thread-entry -->';

/** A pattern parsed into its two halves. `## Pattern` holds curated prose (the
 *  playbook) followed by an optional `### Lessons` LIFO list; both are bounded
 *  (see the PATTERN_* caps) because an unbounded pattern would grow until it
 *  crowded out the prompt itself. */
export interface AutomationPattern {
  playbook: string;
  lessons: PatternLesson[];
}

export interface PatternLesson {
  /** Local calendar date the lesson was recorded, `YYYY-MM-DD`. */
  date: string;
  text: string;
}

/** One recorded attempt (or non-attempt) at a scheduled or manual run. Every
 *  field is written explicitly by whichever code path produces the event —
 *  there is no "partial" RunEvent. */
export interface RunEvent {
  /** The scheduled fire this event answers for — NEVER `now` at record time
   *  (a catch-up run still records the original fire, or watermark math breaks). */
  firedAt: string;
  startedAt: string;
  finishedAt: string;
  status: RunStatus;
  durationMs: number;
  outputPath: string | null;
  error: string | null;
  exitCode: number | null;
  sessionId: string | null;
  costUsd: number | null;
  numTurns: number | null;
  /** 0 does not mean "none occurred" on every status — see the runner's
   *  operator-kill path, where telemetry was never collected. */
  permissionDenials: number;
  /** A light (read-only, `dontAsk`) run (uye-bildirim K7): its refusals are the owner's to see. */
  light?: true;
  /** A light run's refused calls (the runner's `deniedCallsOf`, capped), for the routine's need. */
  deniedCalls?: Array<{ tool: string; input: string }>;
  /** The fact this row stands for was already sent to Telegram (awaiting-approval, not-approved):
   *  the runner's forward sends each fact once, also while the app is closed. */
  toldFact?: string;
}

/** Cache snapshot at `automations/cache/<slug>.json` — brain-synced. */
export interface AutomationCache {
  slug: string;
  lastRunAt: string | null;
  /** THE WATERMARK. Advances iff a child process actually started for that
   *  fire — never on `blocked`/`deferred`/`orphaned`, always on `ok`/`timeout`,
   *  and on `failed` only when the spawn itself succeeded. */
  lastFireAt: string | null;
  status: RunStatus | null;
  durationMs: number | null;
  outputPath: string | null;
  error: string | null;
  exitCode: number | null;
  /** Newest first, bounded to HISTORY_LIMIT. */
  history: RunEvent[];
  /** A Super automation only: first tick that saw it switched off (cleared when it comes back). */
  pausedAt?: string;
  /** A Super automation only: when it came back on. No fire before it is owed or missed. */
  liveFrom?: string;
  /** A limited Super schedule only (`once_on` / `max_runs`, super/schedule-limit.ts): fires so far. */
  runsDone?: number;
  /** A limited Super schedule only: when its last fire retired it (switched off as done). */
  retiredAt?: string;
}

// ─── Answer channels + steers ───────────────────────────────────────────────
//
// The review CARD is gone (`review.ts`/`card-registry.ts` deleted in wave 9);
// `AutomationQuestion` below is its successor. These two survive it because a
// question needs them just as much: where an answer arrived from, and the trail
// of corrections a human gave before answering.
//
// The `REVIEW_` prefix is kept deliberately. Renaming these constants would be
// a rename with no behaviour behind it, and their VALUES appear in on-disk
// records written by earlier versions — a question's `answeredVia` reads the
// same strings a card's `resolvedVia` did.

/** Where a verdict or steer came from. Recorded so a card can say who answered
 *  it and from where — and so the OTHER channels can re-render a card that was
 *  resolved somewhere else. */
export const REVIEW_CHANNELS = ['dashboard', 'cli', 'telegram', 'notification'] as const;
export type ReviewChannel = (typeof REVIEW_CHANNELS)[number];

/** The channels a NEW verdict or steer may be recorded with. `telegram` is a
 *  LEGACY value: records written by the retired per-routine Telegram channel still
 *  parse with it (it stays in {@link REVIEW_CHANNELS}), but no writer can set it. */
export const SETTABLE_REVIEW_CHANNELS = ['dashboard', 'cli', 'notification'] as const;
export type SettableReviewChannel = (typeof SETTABLE_REVIEW_CHANNELS)[number];

/** One correction a human gave a pending question (or, on the legacy surface, a
 *  pending card). Kept on the record itself — not only in the resumed
 *  transcript — so every channel can show the trail without reading a session
 *  file, and so the distilled lesson stays traceable to its steer. */
export interface QuestionSteer {
  at: string;
  via: ReviewChannel;
  /** The human's words, VERBATIM. Never rendered into the proposal body and
   *  never executed — it reaches the run only as an instruction ordered after
   *  the verdict preamble, fenced as a correction. */
  text: string;
  /** The imperative lesson this steer distilled into, once `automations learn`
   *  has recorded it. null ⇒ distillation has not run (or failed) — the steer
   *  still stands, it just taught nothing durable. */
  lesson: string | null;
}

// ─── Questions (the human-in-the-loop successor to review cards) ────────────
//
// A question is what a run hands a human when it must ask before going on. It
// inherits the review card's one load-bearing property — THE ANSWER RESUMES THE
// SESSION THAT ASKED — and drops the queue around it: the question is delivered
// where the human already is (their own chat), not onto a board
// nobody is standing in front of at 18:00.
//
// That property is why a question stores a `sessionId` and NOTHING RESEMBLING A
// COMMAND. Answering does not execute a payload the question carries; it
// unblocks a conversation the approved prompt already bought. A question that
// carried an executable action would be a genuinely new capability on top of
// `bypassPermissions`; one that says "keep going" is not.
//
// Questions are MACHINE-LOCAL and never brain-synced, for the same reason the
// approval registry is not: a resumable session id is a capability, so a synced
// question invites someone else's machine to resolve yours.

/** Where a question was asked, and therefore where its answer comes back. */
export const HITL_CHANNELS = ['chat', 'telegram'] as const;
export type HitlChannel = (typeof HITL_CHANNELS)[number];
/** Where a NEW question may be asked. `telegram` only parses, from records the
 *  retired per-routine Telegram channel wrote; nothing can create one. */
export type SettableHitlChannel = Exclude<HitlChannel, 'telegram'>;

/**
 * WHICH GATE this question belongs to. A SECURITY DISCRIMINATOR, not ergonomics
 * — read this before touching any code that answers a question.
 *
 * - `flow-hitl` — the run is already approved and mid-flight; it stopped to ask.
 *   This is the ONLY kind that may be answered through the verdict machinery
 *   (`resumeWithAnswer` → `buildResumeArgs`), because resuming it continues a
 *   conversation a human already granted `bypassPermissions` to.
 *
 * - `approval` — the manifest CHANGED since it was last approved, and the run
 *   is asking about the diff. It must NEVER reach `resumeWithAnswer`.
 *   `buildResumeArgs` hardcodes `--permission-mode bypassPermissions`, and at
 *   the moment this question exists the manifest is BY DEFINITION unapproved —
 *   resuming it would let an unapproved manifest bootstrap its own elevated
 *   execution, which is precisely the attack the sha256 tripwire exists to
 *   prevent, arriving through a door the tripwire does not watch. Answering
 *   "yes" instead calls `approveAutomation` and starts a FRESH run; the
 *   question's own session is discarded, never continued.
 *
 * The two are one field rather than two stores because every surface renders
 * and routes them identically right up to the answer, and a branch the router
 * must take is safer as a value it cannot forget to read than as a convention.
 */
export const QUESTION_KINDS = ['approval', 'flow-hitl'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

/** `pending` until a human answers. `expired` is reserved and is NOT written by
 *  any current path: a question deliberately never times out (D-J). An expiry
 *  would silently convert an unanswered question into a resumed run, which is
 *  the exact opposite of what the gate is for. It exists so a future opt-in
 *  expiry has a state to write, and so a lenient read has somewhere to put an
 *  unrecognised value it must not treat as `pending`. */
export const QUESTION_STATES = ['pending', 'answered', 'expired'] as const;
export type QuestionState = (typeof QUESTION_STATES)[number];

/** A question awaiting (or having received) a human's answer. */
export interface AutomationQuestion {
  /** Filename-safe, unique per slug. */
  id: string;
  slug: string;
  /** `'agent'` when the asking run was the agent's CALL target (a task
   *  assignment on a same-slug pair): the answer must resume that target, never
   *  the slug's job. Absent ⇒ whatever `getAutomation` resolves, as before. */
  target?: 'agent';
  /** `kind: 'approval'` only: the task the asking agent run carried, so approving
   *  re-runs the agent WITH it. Absent ⇒ no task (approving then does not
   *  re-run an agent target: a bare re-run would have nothing to do). The run's
   *  `ask` text is never recorded here — it is not stored anywhere by design. */
  task?: { slug: string; name: string; note?: string | null };
  /** The scheduled fire the asking run answered for — ties the question back to
   *  its RunEvent without duplicating the event. */
  runFiredAt: string;
  /**
   * The claude conversation that asked, and the whole point of the record: an
   * answer `--resume`s exactly this. null ⇒ the run produced no session id, so
   * the question can be closed but never resumed — surfaces must say so rather
   * than offering a control that cannot work.
   *
   * ALWAYS null when `kind === 'approval'`. That is not incidental: see
   * {@link QUESTION_KINDS}. The authority on what may actually be resumed is
   * never this field anyway — it is the machine-local session binding, which
   * only the runner writes.
   */
  sessionId: string | null;
  /** WHICH GATE — see {@link QUESTION_KINDS}. Security-load-bearing. */
  kind: QuestionKind;
  channel: HitlChannel;
  /** What the human is being asked, in the run's own words. */
  question: string;
  /** The answers offered. Empty ⇒ free text. Never a command — a choice is a
   *  label the asking session interprets, not something a surface executes. */
  choices: string[];
  state: QuestionState;
  answeredAt: string | null;
  answeredVia: ReviewChannel | null;
  /** What the human chose or typed, VERBATIM. */
  answer: string | null;
  /** What the agent said after the answer resumed it — the answer to "so what
   *  actually happened?", which a resolved question is otherwise unable to
   *  give. null until an answer has been acted on. */
  resolutionNote: string | null;
  /**
   * Set when the answer's resume did NOT complete cleanly.
   *
   * Load-bearing, and the reason it is a field rather than a log line: the
   * answer is persisted BEFORE the resume spawns (a crash in that window must
   * not replay the act), so a question whose resume then failed reads
   * `answered` on disk while nothing may have been carried out. Without this
   * field that record is indistinguishable from a clean success — the one state
   * a human must never be shown as done.
   */
  resolutionError: string | null;
  /** `'routine'` when a conversation turn proposed a scheduled routine
   *  (`automations propose --routine`): the only kind of question `automations create
   *  --answer` accepts. Absent on every other question. */
  proposes?: 'routine';
  /** The automation a run created on this answer (`automations create --answer`). One
   *  answer sets up one routine: a second create naming this question is refused. Absent
   *  until then. */
  routine?: string;
  /** Newest LAST — a steer trail reads as a conversation, unlike the LIFO
   *  ledgers elsewhere in the brain, which are scanned newest-first. */
  steers: QuestionSteer[];
  /** Per-channel handles for a question already rendered somewhere. Written only by
   *  the retired per-routine Telegram channel; kept so old records still parse. */
  channelRefs: Record<string, string>;
  createdAt: string;
}

/** Directory holding questions, under `automations/`. Machine-local, never
 *  brain-synced — covered by {@link AUTOMATIONS_REVIEW_GITIGNORE_ENTRIES}. */
export const HITL_DIR = 'hitl';

/** Directory holding review cards, under `automations/`. Machine-local.
 *  LEGACY — superseded by {@link HITL_DIR}. Deliberately still `'review'`: the
 *  review surface is alive until the last of its six importers is migrated, and
 *  repointing this constant early would make the old code read and write the
 *  new directory, colliding with the question store mid-migration. */
export const REVIEW_DIR = 'review';
/** Cap on a steer trail — past this, the oldest steers drop off. A human who
 *  has corrected the same thing this many times is not steering any more, and
 *  the trail is prepended to a resumed session, so it is subject to the same
 *  "never crowd out the actual job" rule as the pattern. Applies to
 *  {@link AutomationQuestion.steers} and, until it is retired, the legacy
 *  card's trail — one cap, because it bounds one prompt. */
export const REVIEW_STEER_LIMIT = 12;
/** Ceiling on a rendered question or card body. Something a human cannot read
 *  on a phone is something that gets rubber-stamped. */
export const REVIEW_BODY_MAX_CHARS = 8_000;
/**
 * Machine-local human-in-the-loop artifacts under `automations/` — questions,
 * none of which may ever be committed. Each holds a live, resumable session
 * id, and `sleep done` auto-commits, so a miss here publishes a
 * `bypassPermissions` capability to every teammate who pulls.
 *
 * THE NAME IS THE CONTRACT. `runner.ts` step 6 and `store.ts` both import this
 * BY NAME and re-ensure it on every run, so extending the VALUE covers a new
 * directory with zero code edit anywhere else — which is exactly why the
 * question directory was added here rather than as a new constant nothing
 * calls.
 *
 * The legacy `automations/review/` line lived here for the duration of the
 * review→question migration and is gone now that the review surface is: T12
 * deleted `review.ts`/`card-registry.ts`, so nothing under `automations/`
 * writes a card any more, and `runner.ts` calls `removeGitignoreEntries` once
 * to strip the stale line from a `.gitignore` written before this migration
 * (never repeats it — `removeGitignoreEntries` is itself idempotent).
 *
 * DELIBERATELY NOT part of {@link AUTOMATIONS_GITIGNORE_ENTRIES}. That array is
 * the base-wildcard set that `automations share` writes negations against, and
 * `negationIsEffective` treats ANY base entry appearing after a negation as
 * having silently killed it. Appending a new base wildcard to an existing
 * `.gitignore` that already carries share negations would therefore report
 * every one of them as broken — a false alarm, since nothing under this
 * directory can match a shared manifest, cache record or output file. It has
 * no shareable direction at all, so it gets its own block and stays out of the
 * ordering dance entirely.
 */
export const AUTOMATIONS_REVIEW_GITIGNORE_ENTRIES = ['automations/hitl/'];
export const AUTOMATIONS_REVIEW_GITIGNORE_ENTRIES_ROOT = ['_dream_context/automations/hitl/'];

/**
 * Agent photos — their own block, and OUT of the share-negation ordering set,
 * for exactly the reason spelled out above {@link AUTOMATIONS_REVIEW_GITIGNORE_ENTRIES}:
 * appending a new base wildcard below existing negations makes
 * `negationIsEffective` report every one of them as broken.
 *
 * The consequence is deliberate and is the fail-safe direction: a SHARED
 * agent's photo does not travel to the team brain either. A teammate sees that
 * agent's initials, which is a cosmetic loss; the alternative — a private
 * agent's photo publishing because the wildcard had to live in the ordering
 * set — is a real one. Publishing photos is a later decision, and it wants the
 * repair pass that `shareAutomation` already performs, not a wildcard appended
 * here.
 */
/**
 * Threads (plan threads C1, settled r3-critic-1): the owner's posts never leave this Mac in
 * phase 1, shared members included. Its own entry, OUTSIDE the private-by-default block on
 * purpose: no negation for it is ever written, so it has no ordering to keep, and it is written on
 * a vault's first post even when the vault has no automations block. Two segments below
 * `automations/posts` (every author folder's day files), the same shape as the threads entry.
 */
export const AUTOMATIONS_POSTS_GITIGNORE_ENTRIES = ['automations/posts/*/*'];
export const AUTOMATIONS_POSTS_GITIGNORE_ENTRIES_ROOT = ['_dream_context/automations/posts/*/*'];

export const AUTOMATIONS_PHOTO_GITIGNORE_ENTRIES = ['automations/photos/'];
export const AUTOMATIONS_PHOTO_GITIGNORE_ENTRIES_ROOT = ['_dream_context/automations/photos/'];

/** Machine-local record of an in-flight (or just-finished) child, written only
 *  on a successful spawn, so an orphaned process group stays findable after its
 *  runner is SIGKILLed out from under it. NEVER brain-synced — lives beside the
 *  lock file under `automations/cache/`, gitignored. */
export interface RunSidecar {
  slug: string;
  /** A light job: `automations kill` then moves no schedule watermark. Absent on any other run. */
  light?: true;
  /** `runLeavesNoSession`: a follow-up to this run has no session to resume. */
  noSession?: true;
  /** The parallel turn's slot (`runSlotKey`), when it has one: its lock and this record are its
   *  own files. Absent: the member's one exclusive run (a scheduled fire, a task step). */
  slot?: string;
  runnerPid: number;
  childPid: number;
  childPgid: number;
  fireAt: string;
  startedAt: string;
  timeoutAt: string;
  /**
   * WHAT this child actually is, so `automations kill` can tell the operator
   * what they are about to kill: the job itself, or the short restricted
   * session that is only asking whether a changed manifest may run.
   *
   * OPTIONAL, and absent reads as `'run'` — the same "a field added later reads
   * as its pre-feature default" discipline `learning`, `review` and `notify`
   * follow on the manifest. A sidecar written before this field existed
   * describes a real run, which is what `'run'` means, so callers read
   * `sidecar.kind ?? 'run'` and no writer is forced to change. There is no
   * hash or byte-identity concern here (a sidecar is machine-local and lives
   * for one run), which is exactly why this may be optional where
   * {@link AutomationManifest.flow} may not.
   */
  kind?: 'run' | 'question';
  /** `'agent'` when this run is the agent's call target (`target: 'agent'`), so a
   *  question its child proposes records it. Absent ⇒ what `getAutomation` resolves. */
  target?: 'agent';
}

/**
 * A fire that was DUE but could not start, held until the next tick can drain
 * it. Machine-local, never brain-synced: a synced queue would be a remote-write
 * primitive — a teammate pushing an entry would make YOUR machine execute an
 * automation at a time you did not schedule, spending your `bypassPermissions`
 * grant. Same threat class as a synced review card.
 *
 * At most ONE entry per slug, BY CONSTRUCTION (an object key), which IS the
 * "a second enqueue drops the older waiting entry" rule rather than a check
 * that could be forgotten.
 */
export interface QueuedFire {
  slug: string;
  /** The ORIGINAL scheduled fire this entry owes — never the moment it was
   *  enqueued, or draining would advance the watermark to drain time and the
   *  catch-up bound would be measured from the wrong instant. */
  firedAt: string;
  /** When it was parked. Diagnostics only; never used for watermark math. */
  enqueuedAt: string;
}

/** The exact fields the approval sha256 is computed over — the CLI's
 *  `approve` diff and the registry's hash must both operate on precisely this
 *  shape, so neither can drift from what the other reviews. Kept in lockstep
 *  with {@link APPROVAL_DIFF_FIELDS}: every key here has a matching entry
 *  there, in the same order. */
export interface ApprovalPayloadFields {
  prompt: string;
  outputInstructions: string;
  model: string | null;
  effort: EffortLevel | null;
  timeoutMinutes: number;
  outputDir: string | null;
  /** Hashed because it widens the run's INPUT surface to a self-rewritten
   *  file. The pattern's CONTENTS are deliberately not hashed — they change
   *  every run by design — which is precisely why the switch that admits them
   *  has to be. */
  learning: boolean;
  /** Hashed because it is a GATE, and the direction that matters is removal:
   *  an approved automation whose `review` a teammate edits back to `off` must
   *  block until a human here re-approves. (The other direction costs a
   *  re-approval too — a pure manifest hash has no memory of the previous
   *  mode — but a local write verb re-approves on the spot, so turning review
   *  ON from this machine is free in practice.) */
  review: ReviewMode;
  /** Hashed because the graph decides what the run's prompt SAYS — which nodes
   *  contribute instructions, whether it must stop and ask before publishing,
   *  and where the report goes. A teammate's synced edit that deletes a `hitl`
   *  node has removed a human gate, exactly like editing `review` back to
   *  `off`, and must block until someone here re-approves.
   *
   *  Always present here (as `null` when the manifest has no flow), unlike the
   *  hash payload, which OMITS it entirely when null — this shape is for
   *  DISPLAY, so there is no byte-identity constraint to preserve and a
   *  reviewer must be able to see that a flow exists at all. */
  flow: FlowGraph | null;
  /** Hashed because it decides the run's whole permission envelope: a
   *  home-board agent runs scoped to that board, an agent without one runs
   *  unscoped. A teammate's synced edit that removes or re-points it must block
   *  until a human here re-approves. Present as `null` when unset, for the same
   *  display reason as `flow`. */
  whiteboard: string | null;
  /** Hashed because it is part of what the run is told to do: an automation's
   *  `## Job` sits beside its agent's prompt. Present as `''` when absent, for
   *  the same display reason as `flow`. */
  job: string;
  /** Hashed because it shapes how the run behaves: the agent's `## Soul` sits
   *  beside its prompt in every run and conversation. Present as `''` when
   *  absent, for the same display reason as `flow`. */
  soul: string;
  /** Hashed because it decides the permission mode every session of the agent runs in.
   *  Always present here (as `balanced` when unset), for the same display reason as `flow`. */
  autonomy: AgentAutonomy;
  /** Hashed because it opens tools in a light job. '' when absent. */
  readTools: string;
  /** Hashed because it decides which vendor reads the prompt and under which envelope it runs. */
  tool: string | null;
  /** Hashed because it decides which app's brief the run is given. '' when it has none. */
  app: string;
  /** Hashed because it limits a home-board agent to its board (frontmatter `scope: board`).
   *  Always present (false when unset), so a reviewer sees a limit appear or go. */
  boardOnly: boolean;
  /** Hashed because it lets an unattended run change things through an app. '' when none. */
  appTools: string;
  /** Hashed: a Super automation is a turn of the Super session, not a headless run. '' when headless. */
  target: string;
  /** Hashed: where the result goes (Telegram is outflow). '' at the default. */
  reply: string;
  /** Hashed: the condition script a scheduled fire runs before any model. '' when none. */
  condition: string;
  /** Hashed beside a condition: which answer wakes the agent ('true' or 'false'). '' when none. */
  conditionWake: string;
  /** Hashed: the groups and channels the result is posted to (outflow). '' when none. */
  post: string;
}

/** Env var naming a home-board agent's board for its spawned child; the CLI's
 *  whiteboard write verbs refuse any other board while it is set. */
export const AGENT_BOARD_ENV = 'DREAMCONTEXT_AGENT_BOARD';
/** Env var naming the running agent's own slug; `automations post|learn|propose`
 *  refuse any other slug while it is set. */
export const AGENT_SELF_ENV = 'DREAMCONTEXT_AGENT_SELF';
/** Env var marking a CONVERSATION with an agent (a Chat tab, its stage, a board card): set on
 *  every such child, so a CLI verb the owner alone may run refuses it as it refuses a run. */
export const AGENT_CHAT_ENV = 'DREAMCONTEXT_AGENT_CHAT';

/** Env var set on the Super Agent's session and its children: chats no owner is typing in, reading
 *  text nobody here wrote. What they create is not approved by creating it. */
export const SUPER_CREW_ENV = 'DREAMCONTEXT_SUPER_CREW';

/** Env var on an AI Team member's OWN Super chat (plan-r10 1), beside `DREAMCONTEXT_AGENT_CHAT`
 *  (which keeps every owner-only verb refused there): its member slug. `dreamcontext super` lets
 *  that one process through (`callSuper`); the marker grants nothing by itself, the server's token
 *  check is the gate. */
export const MEMBER_SUPER_ENV = 'DREAMCONTEXT_MEMBER_SUPER';
/** Env var on a member Super's CHILDREN (security r8-2): the member's slug. `insideAgentRun` is true
 *  for them, so no owner-only verb runs there, and their permission mode never exceeds the member's. */
export const MEMBER_CREW_ENV = 'DREAMCONTEXT_MEMBER_CREW';

/** Env var on a project's FIRST READ (plan ilk-acilis Next work): `insideAgentRun` is true there, so no
 *  owner-only verb runs, and `memory recall` stays in this vault. */
export const FIRST_READ_ENV = 'DREAMCONTEXT_FIRST_READ';

/** True when a create must leave its approval to the owner: an agent's run or conversation, or the
 *  Super Agent's crew. The owner's own Chat keeps "the human who wrote it approved it". */
export function createNeedsOwner(env: NodeJS.ProcessEnv = process.env): boolean {
  return insideAgentRun(env) || !!env[SUPER_CREW_ENV];
}

/** True inside anything an agent drives: a run (scheduled, called, a task job) or a conversation
 *  with it. The ONE predicate every owner-only CLI verb asks (autonomy, filing approval, assign). */
export function insideAgentRun(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[AGENT_SELF_ENV] !== undefined || env.DREAMCONTEXT_AUTOMATION_RUN !== undefined || env[AGENT_CHAT_ENV] !== undefined
    || !!env[MEMBER_CREW_ENV] || env[FIRST_READ_ENV] === '1';
}

/**
 * The one process a member's own Super chat is (plan-r10 1, critic 1): it carries
 * `DREAMCONTEXT_MEMBER_SUPER` equal to its `DREAMCONTEXT_AGENT_CHAT`, and neither a run's
 * `DREAMCONTEXT_AGENT_SELF` nor `DREAMCONTEXT_AUTOMATION_RUN` (an inherited key is still not the
 * Super). Its slug, or null. Only `dreamcontext super` asks this; every owner-only verb still asks
 * `insideAgentRun`, which stays true here.
 */
export function memberSuperProcess(env: NodeJS.ProcessEnv = process.env): string | null {
  const slug = env[MEMBER_SUPER_ENV];
  if (!slug || slug !== env[AGENT_CHAT_ENV]) return null;
  if (env[AGENT_SELF_ENV] !== undefined || env.DREAMCONTEXT_AUTOMATION_RUN !== undefined) return null;
  if (env[MEMBER_CREW_ENV]) return null;
  return slug;
}

/** Env var naming the per-spawn scratch folder a home-board agent may write. */
export const AGENT_SCRATCH_ENV = 'DREAMCONTEXT_AGENT_SCRATCH';

/** The board a single turn is about: a home agent's own board, or the board an
 *  attached agent's card was talking from. Absent/null ⇒ no board context. */
export interface BoardTurnInput {
  board?: string | null;
}

/** Domain error for the automations subsystem — thrown only by strict
 *  validation/write paths; read paths stay lenient and never throw. */
export class AutomationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AutomationError';
  }
}

export const DEFAULT_TIMEOUT_MINUTES = 15;
export const MAX_TIMEOUT_MINUTES = 60;
export const DEFAULT_CATCHUP_HOURS = 6;
export const MAX_CATCHUP_HOURS = 168;
/** Bound on `AutomationCache.history` — oldest entries drop off. */
export const HISTORY_LIMIT = 50;
/** Prompt sanitization caps at this many bytes (strip NULs, never flatten
 *  newlines — `-p` takes a genuine multi-line argument). */
export const MAX_PROMPT_BYTES = 100_000;
/** Runner stdout is bounded to this many bytes before truncation. */
export const MAX_STDOUT_BYTES = 2_000_000;
/** Stderr tail kept for a failed run's error record. */
export const STDERR_TAIL_BYTES = 4_096;
/** Grace period between SIGTERM and SIGKILL on the timeout path only — never
 *  on a server-shutdown or operator-kill path, both of which SIGKILL the
 *  process group immediately. */
export const KILL_GRACE_MS = 10_000;
export const DISPATCHER_LABEL = 'com.dreamcontext.automations';
/**
 * How often the dispatcher wakes. A minute, not five (owner 2026-11-08): a routine set for 15:45
 * started at 15:48:57, because the dispatcher had last woken at 15:42:33 and woke again only at
 * 15:47:33. An idle wake reads the registry and the manifests and spawns nothing; launchd never
 * starts a second one while a wake is still running a job, so a short interval cannot overlap.
 */
export const TICK_INTERVAL_SECONDS = 60;
/** Dispatcher log rotates (renamed to `.log.1`) past this size. */
export const LOG_ROTATE_BYTES = 1_048_576;
/** Manifests are flat at `automations/<slug>.md`, so these sibling directory
 *  names are reserved and cannot be used as a slug.
 *
 *  `'review'` STAYS alongside `'hitl'` even after questions replace cards: the
 *  reservation is about a name colliding with a directory that exists ON DISK,
 *  and `automations/review/` outlives the code that wrote it on any brain that
 *  ever staged a card. Freeing the name would let a new automation called
 *  `review` collide with that directory. Reserving one extra word costs
 *  nothing; un-reserving one is unrecoverable for whoever hits it. */
export const RESERVED_SLUGS = ['cache', 'output', 'review', 'hitl'] as const;
export const APPROVAL_PAYLOAD_VERSION = 'automation-approval/v1';
/** The exact field set `approve` must diff — kept in lockstep with
 *  ApprovalPayloadFields so the CLI's review surface can never diverge from
 *  what is actually hashed. `effort` sits between `model` and
 *  `timeoutMinutes`: all three are execution-envelope levers on an
 *  already-approved prompt. `flow`, `whiteboard`, `job` then `soul` are LAST, mirroring
 *  their position in `canonicalApprovalPayload`'s literal — the two orders must
 *  not drift, or the surface a human reviews stops matching the bytes that were
 *  hashed. */
/** `target:` values: only the Super session today. */
export type AutomationTarget = 'super';
/** `reply:` values. */
export const AUTOMATION_REPLIES = ['telegram', 'mac', 'auto'] as const;
export type AutomationReply = (typeof AUTOMATION_REPLIES)[number];
/** True when the manifest carries a field only the owner (or his own Super) may approve. */
export function needsOwnerConsent(m: { target?: string; reply?: string; post?: readonly string[] }): boolean {
  return m.target === 'super' || m.reply === 'telegram' || m.reply === 'auto' || (m.post?.length ?? 0) > 0;
}

/** One `post:` entry: a bound Telegram group (`tg-group:<negative chat id>`) or a Slack channel. */
export const ROUTINE_POST_RE = /^(?:tg-group:-\d{1,20}|slack:[CG][A-Z0-9]{2,30})$/;

/** `post:` as stored: valid entries only, each once, in the order written (unknown ones are dropped). */
export function postOf(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const e of v) if (typeof e === 'string' && ROUTINE_POST_RE.test(e.trim()) && !out.includes(e.trim())) out.push(e.trim());
  return out;
}
/** Where the result really goes. A Super automation defaults to `auto` (Telegram while he is
 *  away), so its file and its hash always carry the value: a deleted `reply: mac` line must move
 *  the hash. A plain one defaults to `mac`, where absent and `mac` are the same thing. */
export function effectiveReply(m: { target?: string; reply?: string }): AutomationReply {
  if (m.reply === 'telegram' || m.reply === 'auto' || m.reply === 'mac') return m.reply;
  return m.target === 'super' ? 'auto' : 'mac';
}
/** The `reply` a file and a hash carry: always for a Super automation, else only when not `mac`. */
export function storedReply(m: { target?: string; reply?: string }): AutomationReply | undefined {
  const r = effectiveReply(m);
  return m.target === 'super' || r !== 'mac' ? r : undefined;
}

export const APPROVAL_DIFF_FIELDS = [
  'prompt',
  'outputInstructions',
  'model',
  'effort',
  'timeoutMinutes',
  'outputDir',
  'learning',
  'review',
  'flow',
  'whiteboard',
  'job',
  'soul',
  'autonomy',
  'readTools',
  'tool',
  'app',
  'boardOnly',
  'appTools',
  // Appended LAST and omitted at their default (pattern: a new field in a consent hash must not
  // re-block everyone): every existing approval keeps its hash.
  'target',
  'reply',
  'condition',
  'conditionWake',
  // slack-izin-profili C5: appended LAST, omitted when empty: every existing approval keeps its hash.
  'post',
] as const;

// ─── Pattern caps ────────────────────────────────────────────────────────────
//
// A count cap is not a size cap (see the Lab review lesson that produced this
// rule): a bounded list of unbounded strings still bloats without limit. Every
// pattern dimension is capped BOTH ways, and the total is capped again on top,
// because this text is prepended to every single run's prompt — an unbounded
// pattern would quietly eat the context the actual job needs.

/**
 * No lesson is ever dropped or cut on WRITE (plan global-uye-ogrenme D6; owner: no regression in
 * memory, no count caps): every lesson is its own line (owner 2026-11-21: no merge). Only the
 * prompt VIEW is bounded, by size ({@link PATTERN_VIEW_LESSON_CHARS}, {@link PATTERN_VIEW_MAX_CHARS}),
 * newest first, and one line names `automations pattern <slug>`, which prints every lesson whole.
 */
export const PATTERN_VIEW_LESSON_CHARS = 600;
/** Room the lessons take in a prompt; past it, one "N older notes" line. */
export const PATTERN_VIEW_MAX_CHARS = 8_000;
/** Playbook prose ceiling. */
export const PATTERN_PLAYBOOK_MAX_CHARS = 4_000;
/** The manifest heading the pattern lives under. */
export const PATTERN_HEADING = 'Pattern';
/** The heading an agent's soul lives under (agent file, or a legacy manifest). */
export const SOUL_HEADING = 'Soul';
export { SOUL_MAX_CHARS } from '../agents/soul-templates.js';
/** The sub-heading its LIFO ledger lives under, inside `## Pattern`. */
export const PATTERN_LESSONS_HEADING = '### Lessons';

/** Ceiling on the notification body. macOS truncates a long banner itself, but
 *  it does so mid-word with no ellipsis — capping here means the user sees a
 *  deliberate end rather than a sentence cut in half. */
export const NOTIFY_BODY_MAX_CHARS = 240;
/** A terminal entry's `result` is the banner's line, so it has the banner's cap. */
export const THREAD_RESULT_MAX_CHARS = NOTIFY_BODY_MAX_CHARS;
/** Beyond this age a sidecar's recorded PGID may have been recycled by the OS —
 *  `automations kill` requires --force past this window rather than trusting
 *  process-group identity blindly. */
export const SIDECAR_PID_REUSE_WINDOW_MS = 60 * 60 * 1000;
/**
 * Machine-local artifacts under `automations/cache/` that must never sync:
 * the per-slug run lock, the in-flight-child sidecar, and the sidecar's own
 * `.tmp` write-then-rename intermediate (`writeRunSidecar` in store.ts writes
 * `<sidecar-path>.tmp` before the atomic rename — that file must be
 * uncommittable for the sub-millisecond window it exists, same as the final
 * path; the lock file has no such intermediate, since `acquireFileLock`
 * creates it directly via an O_EXCL `wx` write, never a temp+rename).
 *
 * Also the PRIVATE-BY-DEFAULT base block: every manifest, cache record and
 * output file is ignored by default; `automations share <slug>` appends three
 * negation lines (see {@link sharedSlugNegations}) that publish exactly that
 * slug. ORDER IS LOAD-BEARING — every wildcard in this array must precede
 * every negation a sharing operation appends afterwards, or git silently
 * drops the negation with no error and no warning: a negation placed above
 * the wildcard it is meant to override is simply never applied, so the user
 * sees `shared: true` and believes the file publishes while it never leaves
 * the machine. Verified empirically. See {@link negationIsEffective} and
 * {@link shareOrderingProblems}, which exist to catch exactly that.
 *
 * The output entry matches a file two path segments below `automations/output`
 * (every dated file under every slug's own output folder) rather than the
 * `automations/output` directory itself — ignoring the directory would stop
 * git from descending into it at all, and no negation could ever re-include a
 * file inside an ignored directory. Same reason the manifest entry matches
 * `*.md` files directly under `automations/`, never the bare directory.
 */
export const AUTOMATIONS_GITIGNORE_ENTRIES = [
  'automations/cache/*.lock',
  'automations/cache/*.run.json',
  'automations/cache/*.run.json.tmp',
  'automations/*.md',
  'automations/cache/*.json',
  'automations/output/*/*',
  'automations/threads/*/*',
];
export const AUTOMATIONS_GITIGNORE_ENTRIES_ROOT = [
  '_dream_context/automations/cache/*.lock',
  '_dream_context/automations/cache/*.run.json',
  '_dream_context/automations/cache/*.run.json.tmp',
  '_dream_context/automations/*.md',
  '_dream_context/automations/cache/*.json',
  '_dream_context/automations/output/*/*',
  '_dream_context/automations/threads/*/*',
];

// ─── Sharing predicates (PURE — operate on already-read .gitignore text) ────
//
// These exist so `store.ts` (shareStateFor) and `sharing.ts` (assertShareOrdering,
// listSharedSlugs) can both be order-aware about what actually publishes
// without importing each other — each reads its own `.gitignore` text and
// calls straight into these.

/** Non-blank, non-comment lines, trimmed, in file order — the only lines that
 *  participate in gitignore pattern evaluation. */
function meaningfulLines(gitignoreText: string): string[] {
  return gitignoreText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
}

/** The longest literal prefix shared by every string in `entries`, or '' if
 *  `entries` is empty or shares none. */
function longestCommonPrefix(entries: readonly string[]): string {
  if (entries.length === 0) return '';
  let prefix = entries[0];
  for (const s of entries.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < s.length && prefix[i] === s[i]) i++;
    prefix = prefix.slice(0, i);
    if (prefix.length === 0) break;
  }
  return prefix;
}

/** The FOUR negation lines that publish ONE slug's manifest, cache record,
 *  output directory and CHANNEL, brain-relative (as they appear in
 *  `_dream_context/.gitignore`). Pure templating — assumes `slug` is already
 *  validated (isSafeAutomationSlug in store.ts); no I/O, no validation here.
 *
 *  The thread line is the reason `automations/threads/*` is a base wildcard at
 *  all. `automations/*.md` matches only files directly under `automations/`,
 *  so a thread at `automations/threads/<slug>/<date>.md` would have published
 *  by default — a PRIVATE automation's channel, carrying exactly the content
 *  private-by-default exists to withhold, synced to the team brain. The photo
 *  block could take a directory ignore of its own (`automations/photos/`) and
 *  stop there; threads cannot, because a SHARED slug's channel must publish,
 *  and git cannot re-include a file inside an ignored directory. Hence a
 *  two-segment wildcard plus this negation, and hence the ordering rule below
 *  matters here more than anywhere. */
export function sharedSlugNegations(slug: string): string[] {
  return [
    `!automations/${slug}.md`,
    `!automations/cache/${slug}.json`,
    `!automations/output/${slug}/*`,
    `!automations/threads/${slug}/*`,
  ];
}

/** Same four lines, project-root-relative (as they appear in the project
 *  root `.gitignore` for in-tree brain-sync mode). */
export function sharedSlugNegationsRoot(slug: string): string[] {
  return [
    `!_dream_context/automations/${slug}.md`,
    `!_dream_context/automations/cache/${slug}.json`,
    `!_dream_context/automations/output/${slug}/*`,
    `!_dream_context/automations/threads/${slug}/*`,
  ];
}

/**
 * True iff `negation` appears verbatim in `gitignoreText` AND no occurrence of
 * any entry in `baseEntries` sits at or after it. Presence of the negation
 * line alone is NOT sufficient — and must never be treated as sufficient by a
 * caller — because git evaluates patterns in file order: a negation written
 * ABOVE the wildcard it is meant to override fires against a path that isn't
 * excluded yet (so it does nothing), and the wildcard below then excludes the
 * path with no later negation to undo it. The file ends up ignored, silently,
 * with no error from git. This was proven empirically on this exact base
 * block: moving one negation above its wildcard was enough to make git commit
 * the "private" file as if it had never been ignored at all — while `shared:
 * true` in frontmatter told the user the opposite. `gitignoreCovers` (a naive
 * set-membership scan elsewhere in this codebase) answers a different, unsafe
 * question — "does this text mention the line" — and must never be used to
 * answer "is this slug actually published".
 */
export function negationIsEffective(gitignoreText: string, negation: string, baseEntries: readonly string[]): boolean {
  const lines = meaningfulLines(gitignoreText);
  const negTrimmed = negation.trim();
  const negIndex = lines.indexOf(negTrimmed);
  if (negIndex === -1) return false;
  for (const entry of baseEntries) {
    const entryTrimmed = entry.trim();
    for (let i = negIndex; i < lines.length; i++) {
      if (lines[i] === entryTrimmed) return false;
    }
  }
  return true;
}

/**
 * Every ordering fault in the automations `.gitignore` block: a negation
 * present in `gitignoreText` whose covering base wildcard(s) are not entirely
 * before it — the exact shape {@link negationIsEffective} reports as silently
 * dropped by git. Empty ⇒ every automations negation in the text is
 * well-formed. Scoped to negations whose un-negated path starts with
 * `baseEntries`' longest common prefix, so an unrelated negation elsewhere in
 * the file (a Lab credentials example, say) is never misreported as a
 * problem.
 */
export function shareOrderingProblems(gitignoreText: string, baseEntries: readonly string[]): string[] {
  const prefix = longestCommonPrefix(baseEntries);
  if (prefix.length === 0) return [];
  const problems: string[] = [];
  for (const line of meaningfulLines(gitignoreText)) {
    if (!line.startsWith('!')) continue;
    if (!line.slice(1).startsWith(prefix)) continue;
    if (!negationIsEffective(gitignoreText, line, baseEntries)) {
      problems.push(`"${line}" is positioned before its base wildcard and will be silently ignored by git.`);
    }
  }
  return problems;
}
