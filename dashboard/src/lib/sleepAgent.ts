import { emitInstance } from '../context/VaultContext';
import { readScopedRaw, removeScoped, writeScopedRaw } from './scopedStorage';

/**
 * The "Run sleep agent" bridge. The header's Sleep-debt tracker lives in the page
 * tree; the Agent surface (which actually spawns Claude Code sessions) is mounted
 * once, ABOVE the page router, so it never remounts on navigation. They can't hold a
 * shared ref, so the tracker asks for a sleep agent by firing an event and the
 * always-mounted `AgentSurface` listens for it — the same decoupled pattern the
 * surface already uses for `dreamcontext-navigate`.
 *
 * ON THE INSTANCE BUS, NOT `window`. A consolidation is the single most project-specific
 * thing this app can start: it rewrites one vault's tasks, knowledge and changelog. On
 * `window`, one click would spawn a `sleep` session in EVERY project the window is holding
 * — several agents consolidating several brains nobody asked about. So the caller passes
 * the bus of the instance it belongs to (`useVault().bus`) and exactly one surface hears it.
 */
export const RUN_SLEEP_AGENT_EVENT = 'dreamcontext-run-sleep-agent';

/** The tab title used for the spawned consolidation session, so it's trackable in the
 *  bottom-right dock. Also the dedup key — a second request focuses the live one. */
export const SLEEP_AGENT_TITLE = 'Sleep';

/**
 * The instruction handed to the spawned Claude Code session. A single line (no
 * newlines: a bare `\n` would submit early in Claude's readline) that runs the
 * project's sleep: `sleep start`, the one sleep-coordinator sub-agent, `sleep done`.
 * Never a question: anything a person must decide becomes an alert record.
 *
 * The dispatch sentence is load-bearing, not emphasis. Claude Code appends "Do not
 * call the AgentTool unless the user requested it" to every Opus 5 system prompt,
 * which outranks SKILL.md. This text IS the user's turn, so naming the one sub-agent
 * here is what makes the condition true at the one entry point that can't rely on a hook.
 */
// MIRRORS `SLEEP_AGENT_PROMPT` in src/lib/sleep-prompt.ts: the dashboard is a
// separate Vite package with no import path into the CLI's src/, so the text is
// hand-copied and `tests/unit/sleep-prompt-mirror.test.ts` fails the build if the
// two drift. Both the Sleep button and the background auto-sleep dispatcher must
// ask for the SAME cycle, or a background sleep quietly does something else.
export const SLEEP_AGENT_PROMPT =
  'Run a dreamcontext memory consolidation ("sleep") for THIS project now, fully on its own: ' +
  'never ask a question; anything a person must decide becomes an alert record for them. ' +
  'Run `dreamcontext sleep start --json`, then dispatch via the Agent tool ' +
  'exactly one sub-agent, sleep-coordinator, which reviews the sleep packet `sleep start` writes ' +
  'and may hand one oversized item (a PRD rewrite) to one more sub-agent, ' +
  'on the model `sleep start` prints for it and with the packet path it prints. I am explicitly ' +
  'requesting that one sub-agent; do NOT run its review inline in your own context. Then close the ' +
  'cycle with `dreamcontext sleep done "<one-paragraph summary>"` plus the `--checked` and `--alert` ' +
  'lines the coordinator returns. When finished, reply with a SHORT Markdown summary of what was consolidated.';

/**
 * Memory V1 (plan hafiza-v2-ayar): 8a99127b4's prompt, byte for byte. A V1 project's sleep is the
 * four-specialist fan-out, so its Sleep button must ask for that cycle. Mirrors the V1 copy of
 * `SLEEP_AGENT_PROMPT` lane A keeps under src/lib/memory-v1/.
 */
export const SLEEP_AGENT_PROMPT_V1 =
  'Think hard. Run a full dreamcontext memory consolidation ("sleep") for THIS project ' +
  'now, fully autonomously — do NOT ask any questions. Follow the project\'s dreamcontext ' +
  'sleep flow: pin the epoch with `dreamcontext sleep start`, reconcile the task / changelog ' +
  '/ knowledge / feature files to current truth (prefer updating existing entities over ' +
  'creating new ones), then close the cycle with `dreamcontext sleep done "<one-paragraph ' +
  'summary>"` (add --product-ran when sleep-product ran) to reset the debt. ' +
  'I am explicitly requesting the sub-agent fan-out: dispatch ' +
  'the sleep specialists as PARALLEL sub-agents via the Agent tool (sleep-tasks + sleep-state ' +
  'always; sleep-product and sleep-learn only when their signals fire ' +
  '(sleep-product: knowledge/feature/research signals, or `sleep start` reports automation ' +
  'output or app findings; ' +
  'sleep-learn: learning is enabled and a thesis is due)), ' +
  'each on the model `sleep start` prints for it and with the sleep packet paths it prints (the specialists read the packet instead of rebuilding their input), ' +
  'do NOT run those passes inline in your own ' +
  'context. When finished, reply with a SHORT Markdown summary of what was consolidated.';

/** The prompt for a project on memory `version` (V1 until the project moved). */
export function sleepAgentPrompt(version: 1 | 2): string {
  return version === 2 ? SLEEP_AGENT_PROMPT : SLEEP_AGENT_PROMPT_V1;
}

/** Ask THIS project's Agent surface to open + run a "Sleep" consolidation session. */
export function runSleepAgent(bus: EventTarget): void {
  emitInstance(bus, RUN_SLEEP_AGENT_EVENT);
}

// ── "Waiting to sleep" shim ─────────────────────────────────────────────────────────
// There's a gap between clicking "Run sleep agent" and the spawned session actually
// running `dreamcontext sleep start` (which stamps `sleep_started_at` — the authoritative
// "sleeping" signal the tracker polls for): the agent has to boot, read the prompt, think,
// and type the command. During that gap the tracker had no way to show anything is
// happening, so the click read as a no-op and invited a confused re-click. We bridge it
// with a short-lived, persisted "pending" marker: set on click, cleared the moment a real
// sleep begins, and self-expiring after a ceiling so a failed spawn never wedges the
// tracker in "Waiting…" forever. Persisted (not React state) so it survives the tracker
// unmounting on navigation; announced so a live tracker reflects it immediately.
//
// PER VAULT, and the marker's own meaning is why: "a consolidation was just requested" is a
// fact about ONE project. Held at a single global key, clicking Run sleep agent in project A
// would put project B's tracker into "Waiting to sleep…" and disable its menu item, for a
// sleep B never asked for and will never see start. It rides `scopedStorage`, and its
// notification rides the instance bus, for the same reason.
//
// The pre-scoping key was the bare `dreamcontext:sleep-pending-at` and is deliberately NOT
// migrated: this marker is ephemeral (see the TTL below) and every app launch starts on a
// fresh origin with empty localStorage, so there is never a legacy value worth adopting —
// and adopting one would hand project A's "waiting" state to whichever project read first,
// which is the exact bug the scoping removes.
const SLEEP_PENDING_KEY = 'sleep-pending-at';
export const SLEEP_PENDING_EVENT = 'dreamcontext-sleep-pending';
/** How long "Waiting to sleep" holds before self-clearing if no real sleep ever starts.
 *  Comfortably longer than a normal boot → `sleep start` (a few tens of seconds, plus the
 *  ~15s sleep-state poll), short enough that a stalled spawn re-enables the button — and the
 *  idle-session re-issue path in AgentSurface — within a few minutes. */
export const SLEEP_PENDING_TTL_MS = 3 * 60_000;

/** Mark a sleep as requested for `vault` — its tracker shows "Waiting to sleep…" until it
 *  truly starts. */
export function markSleepPending(bus: EventTarget, vault: string | null): void {
  writeScopedRaw(vault, SLEEP_PENDING_KEY, String(Date.now()));
  emitInstance(bus, SLEEP_PENDING_EVENT);
}

/** Drop `vault`'s "Waiting to sleep" marker (real sleep began, or we're giving up on it). */
export function clearSleepPending(bus: EventTarget, vault: string | null): void {
  removeScoped(vault, SLEEP_PENDING_KEY);
  emitInstance(bus, SLEEP_PENDING_EVENT);
}

/** The epoch (ms) a sleep was requested at for `vault`, or null if none pending / it expired
 *  past the TTL. */
export function sleepPendingSince(vault: string | null): number | null {
  const raw = readScopedRaw(vault, SLEEP_PENDING_KEY);
  if (!raw) return null;
  const at = Number(raw);
  if (!Number.isFinite(at) || Date.now() - at > SLEEP_PENDING_TTL_MS) return null;
  return at;
}
