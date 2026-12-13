/**
 * The `dream-view` fence payload — one JSON object, discriminated by `type`, that an
 * assistant answer can ask the Chat view to render.
 *
 * WHAT THIS FILE IS *NOT* ANYMORE, and why that matters when reading it. It used to also
 * carry `chart` (five typed renders) and `page` (a seven-widget tree), on the principle that
 * "the agent emits DATA, never code". Both were retired on 2026-08-26: the vocabulary could
 * only ever express what we had pre-built, so anything outside it — a flow, a tabbed
 * comparison, a timeline, two candidate designs side by side — fell back to prose or cost a
 * new widget. The agent now writes the presentation itself in a ```dream-html block
 * (`chat/chatHtmlKit.ts`), drawn in a network-less sandboxed iframe wearing dreamcontext's
 * own CSS. What remains here is everything HTML CANNOT be:
 *
 *   • `insight`   — a tracked metric has ONE canonical rendering; retyping its numbers into
 *                   markup would fork the truth, so the agent names the slug and we draw it.
 *   • `checklist` — an always-on-top OS window, outside the transcript entirely.
 *   • `secret`    — a value that must reach DISK without passing through the agent. HTML
 *                   cannot have a privileged submit; markup the agent wrote could only ever
 *                   hand the value back to the agent, which is the whole thing this avoids.
 *   • `run`       — a real PTY the user types into. Not a picture of a terminal: a process.
 *   • `pin` — the shelf docked to the composer, which never scrolls away.
 *
 * Pure and defensive by design: `parseViewBlock` runs on every streamed token via
 * `chatActions.ts`, so it NEVER throws, and it never lets a malformed payload blank a
 * message — a rejected block just yields `view: null` plus a human-readable notice. Every
 * cap breach is reported the same way: loud, never a silent truncation.
 *
 * No React, no CSS, no `api/client` — this file must stay importable by root vitest with a
 * `.js` specifier (see `tests/unit/chat-actions.test.ts`).
 */

// ---------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------

export const VIEW_TYPES = ['insight', 'checklist', 'secret', 'run', 'mcp', 'pin', 'checkout', 'agent-thread', 'title', 'automation', 'learned', 'app-request', 'voice'] as const;
export type ChatViewType = typeof VIEW_TYPES[number];

export type ChatViewSpec =
  InsightViewSpec | ChecklistViewSpec | SecretViewSpec | RunViewSpec | McpViewSpec
  | PinViewSpec | CheckoutViewSpec | AgentThreadViewSpec | TitleViewSpec
  | AutomationViewSpec | LearnedViewSpec | AppRequestViewSpec | VoiceViewSpec;

/**
 * `type: "insight"` — a Lab insight drawn BY SLUG, with no markup from the agent at all.
 *
 * This is the deliberate hole in "the agent writes the presentation". A tracked metric
 * already has a canonical rendering: the synced cache, the render its manifest declares, the
 * staleness the board shows. An agent retyping those numbers into a `dream-html` block would
 * fork the truth — two spellings of one figure, one of them a transcription. So for anything
 * the Lab already tracks, the agent names it and the app draws it.
 *
 * `view` picks the card body or the fuller detail body. `breakdown` selects pivot axes on a
 * matrix insight and never mutates the insight's stored tweaks — a chat message must not
 * silently re-configure a board card.
 */
export interface InsightViewSpec {
  type: 'insight';
  /** The insight slug, as `dreamcontext lab list` prints it. */
  id: string;
  /** `card` (default) is the board's thumbnail body; `full` is the detail body. */
  view?: 'card' | 'full';
  /** Pivot selection for a matrix (`render: breakdown`) insight. */
  breakdown?: { rows?: string; cols?: string; filter?: Record<string, string> };
}

export interface ChecklistViewSpec {
  type: 'checklist';
  id: string;
  title: string;
  intro?: string;
  submitLabel?: string;
  items: ChecklistItemSpec[];
}

export interface ChecklistItemSpec {
  id: string;
  text: string;
  hint?: string;
  wants?: 'note' | 'file' | 'secret';
}

/**
 * `type: "secret"` — a masked field in the transcript whose value goes to a `.env` file and
 * NOWHERE else. The one card on this surface the agent cannot read the output of.
 *
 * The checklist's `wants:'secret'` field is its older, honest sibling: it submits what you
 * typed as markdown, into the conversation, and says so on its face. That is right for a
 * value the agent has to USE in its next sentence and wrong for a credential, whose
 * destination is a file and whose presence in a transcript the CLI persists to disk cannot
 * be undone. Here the browser POSTs the value to `/api/agent/secret`, the SERVER writes it,
 * and the agent receives a receipt: key, file, character count, sha256 fingerprint. Never
 * the value.
 *
 * `file` is project-relative and must be a `.env`-family file; the server re-validates it
 * and owns every real guard (realpath containment, symlink refusal, git-tracked refusal,
 * gitignore-before-write). What is checked HERE is only what shapes the card.
 */
export interface SecretViewSpec {
  type: 'secret';
  id: string;
  title: string;
  intro?: string;
  /** Project-relative `.env`-family path. Absent ⇒ `.env`. */
  file: string;
  fields: SecretFieldSpec[];
  submitLabel?: string;
  /** A dreamcontext App (its slug): the `.env` is the app's, at its own root. The server resolves
   *  it on this Mac like the CLI does: with `project` that project's app, else the slug (this
   *  project's copy first). */
  app?: string;
  /** With `app`: the app's project, when another project's app shares the slug. */
  project?: string;
}

export interface SecretFieldSpec {
  /** The environment variable name, exactly as it will appear in the file. */
  key: string;
  /** What to call it above the input. Absent ⇒ the key itself. */
  label?: string;
  hint?: string;
}

/**
 * `type: "run"` — a command with a ▶ next to it, which opens a REAL PTY inside the
 * transcript: the user answers its prompts, types the password, picks from its menu, and
 * when the process exits the card reports the exit code back into the conversation so the
 * turn continues on its own.
 *
 * For the commands an agent genuinely cannot run for itself — `firebase login` wants a
 * browser round-trip, `npm login` wants an OTP, anything wanting a sudo password or a y/n.
 * Headless, those either hang until the turn is killed or fail with a confusing error; the
 * alternative the user actually used was another terminal window, which ends the session.
 *
 * Reporting back is the handshake and it is ON by default — the whole point is that the
 * agent picks the thread back up without being told. It is the CARD's switch, not a field
 * here: the user can drop the output and send only the exit code, and whether a command's
 * output is safe to hand back is the user's call to make while looking at it, never a
 * promise the agent gets to make on their behalf.
 */
export interface RunViewSpec {
  type: 'run';
  id: string;
  command: string;
  /** Why the user has to run it rather than the agent — shown as the card's one sentence. */
  why?: string;
  /** Project-relative working directory. Absent ⇒ the project root. */
  cwd?: string;
}

/**
 * `type: "mcp"` — the MCP servers the agent's task needs and this chat cannot use (task
 * mcp-management). Names only: the card draws the chat's OWN live status for each and the one
 * button that brings it back; it reports `MCP connected: …` once, when all are green.
 */
export interface McpViewSpec {
  type: 'mcp';
  id: string;
  /** 1-8 server names as the chat's status lists them. */
  servers: string[];
  /** One sentence: why the task needs them. */
  why?: string;
}

/**
 * `type: "pin"` — a fact the agent wants kept OUT of the transcript, on the shelf docked to
 * the composer's top edge.
 *
 * `weight` is a REQUEST, not a command: the agent asks for a `tag` (one short label sharing
 * the tag line) or a `row` (a lede plus openable detail), and the surface is free to demote
 * a `row` whose content is tag-sized. That is what keeps the shelf's two-row ceiling
 * enforceable no matter what an agent sends — see `lib/shelfModel.ts`'s `effectiveWeight`.
 */
export type PinWeight = 'tag' | 'row';

export interface PinFactSpec {
  label: string;
  /** A loopback http(s) URL, and ONLY loopback — see {@link sanitizeLoopbackUrl}. */
  url?: string;
  /** A marker chip (`worktree`) rather than a value chip: no value, just a state. */
  marker?: boolean;
}

export interface PinViewSpec {
  type: 'pin';
  id: string;
  weight: PinWeight;
  facts: PinFactSpec[];
  lede?: string;
  detail?: string;
  /**
   * True when the SURFACE produced the lede by clamping `detail` — the `…` chip the design
   * calls `.pin-clamp`, which means "the shelf cut this line", not "the author was brief".
   * `validatePin` ALWAYS strips this from author input and never sets it; only the shelf
   * model (`foldViews` → `clampLede`) may. A truncated pin presented as complete is the one
   * dishonesty this flag exists to prevent, so the agent must not be able to fake it.
   */
  ledeClamped?: boolean;
  /**
   * A RETIREMENT rather than a fact: the shelf is asked to forget `id` and to show nothing.
   *
   * Without it the agent could correct a pin forever but never take one down — `foldViews` is
   * id-keyed UPDATE-only and the shelf has no expiry — so a fact that had stopped being true
   * (a port that moved, a blocker that cleared) stood until the USER noticed and pressed `×`.
   * Only `true` ever reaches here; `validatePin` reports any other value and ignores it.
   */
  drop?: true;
}

/**
 * `type: "checkout"` — which checkout this session's WORK belongs to, when it is not the one
 * the session is standing in.
 *
 * The odd one out on this surface: nothing is drawn for it. It is applied by the SERVER, off
 * the same stream it reads tool frames on (src/server/checkout-directive.ts), and the visible
 * result is the shelf's branch chip changing plus one banner naming the outcome. It is parsed
 * here for two reasons and no others: so a legitimate block does not fall through to the
 * unknown-type notice, and so the pane can refresh its session facts at once instead of
 * waiting out the 15s poll.
 *
 * `path` is absolute; `reset: true` withdraws a previous claim and carries no path. The
 * validator is deliberately thin — the SERVER decides whether the directory may be pointed
 * at, and a second opinion here would be a rule that can drift from the one that matters.
 */
export interface CheckoutViewSpec {
  type: 'checkout';
  /** Absolute path, or null for a withdrawal. */
  path: string | null;
  reset?: true;
}

/**
 * `type: "agent-thread"` — one agent's run thread, DERIVED FROM DISK.
 *
 * The same bargain `insight` strikes, for the second kind of thing this app
 * already owns a canonical rendering of. A run's thread is a synced append-only file
 * (`automations/threads/<slug>/<date>.md`) with a per-machine read watermark on top of it;
 * an agent retyping its own posts into the transcript would fork that — two spellings of one
 * exchange, one of them a transcription, and the "unread" it implies would be about nothing.
 * So the agent NAMES the agent and the app draws the thread.
 *
 * Nothing about content may be asserted: `entries`, `text` and `messages` are dropped with a
 * notice, `run` pins one run
 * (`RunEvent.firedAt`, an exact ISO string); omitted, the card shows that agent's newest.
 */
export interface AgentThreadViewSpec {
  type: 'agent-thread';
  /** The automation slug. Validated against the same shape the server's
   *  `isSafeAutomationSlug` enforces — this is a path segment there. */
  slug: string;
  /** `RunEvent.firedAt`, an exact ISO timestamp. Absent ⇒ the newest run. */
  run?: string;
  /** How many trailing entries to draw, 1–20. Absent ⇒ the card's own default. */
  limit?: number;
}

/**
 * `type: "title"` — the name of the tab this conversation lives in, chosen by its own agent.
 *
 * This replaced the Haiku side-call that used to read the first user message and guess a
 * name. The agent in the conversation is the one reader that actually knows what the work is
 * about — after its first look at the code, not from one sentence of the ask — and it is the
 * only one that can tell when the subject has genuinely moved, so it re-sends the block then.
 *
 * Nothing is drawn. `AgentSurface` applies it (`armAgentTitle`), and only onto a tab that
 * still carries its default name or a name this agent gave it: a name the USER typed is never
 * overwritten. `text` is cleaned to one short line by {@link cleanTabTitle}.
 */
export interface TitleViewSpec {
  type: 'title';
  text: string;
}

/**
 * `type: "voice"` — spoken replies in THIS chat, on or off (owner 2026-12-13: "ben yazsam da sen
 * sesli konuş diyorsam sesli konuşacaksın"). The agent sends it when he asks, in any wording, to be
 * answered by voice (`on: true`) or in writing again (`on: false`). The SERVER reads it off the
 * stream (`lib/chat-voice-replies.ts`) and reminds the agent on each of his messages while it is
 * on; the chat draws it as one quiet line, and plays the answer's `dream-voice` block on the device
 * he wrote from (`chatSession.claimVoiceAutoplay`).
 */
export interface VoiceViewSpec {
  type: 'voice';
  on: boolean;
}

// ---------------------------------------------------------------------------------------
// Caps (§1.3) — every breach here degrades loudly: the excess is dropped and a notice
// names what happened. Never a silent truncation.
// ---------------------------------------------------------------------------------------

/**
 * `type: "automation"` — the owner's APPROVAL card for an automation the agent set up and may
 * not approve itself (`automations create` from an agent run or the Super Agent's crew). DERIVED,
 * like `agent-thread`: the block names the slug and nothing else, the app reads what the
 * automation does, how often, its reach and its state from the manifest
 * (`GET /api/automations/:slug/card`), and the owner approves or turns it down there.
 */
export interface AutomationViewSpec {
  type: 'automation';
  slug: string;
}

/**
 * `type: "learned"` — the receipt card of a rule `dreamcontext learn` stored (learning loop C9).
 * DERIVED, like `automation`: the block names the rule id and nothing else; the card reads the
 * record (`GET /api/learned/:id`) and draws its headline, scope, his quote and one action row
 * (Undo for an active rule, Keep and Drop for one waiting for his word).
 */
export interface LearnedViewSpec {
  type: 'learned';
  id: string;
  /** The change an edit receipt names (`learn edit` prints it): the card draws old -> new. */
  eid?: string;
}

/**
 * `type: "app-request"` — the owner's Onayla/Reddet on an app action an agent asked for
 * (`dreamcontext apps install|publish|update|logo --ask` prints the block). DERIVED, like
 * `automation`: the block names the card id and nothing else; the card reads the plan the server
 * built (`GET /api/apps/requests/card/:id`) and decides through the same route as the notch, so
 * one yes anywhere closes every copy (owner 2026-11-13, app-kurulum-claude ek-4).
 */
export interface AppRequestViewSpec {
  type: 'app-request';
  id: string;
}

export const MAX_VIEW_BYTES = 64 * 1024;
export const MAX_VIEWS_PER_MESSAGE = 4;

/** The tag the server wraps a skipped card's hidden turn in (src/server/card-feedback.ts). Here, not
 *  there, so the bridge can tell that turn from the owner's words without importing the server. */
export const CARD_FEEDBACK_TAG = 'dreamcontext-card-feedback';

/** True for the hidden turn that tells the agent a card was skipped. */
export function isCardFeedbackText(text: string): boolean {
  return text.trimStart().startsWith(`<${CARD_FEEDBACK_TAG}>`);
}
export const MAX_CHECKLIST_ITEMS = 40;

// MIRROR — the four below have ONE owner, `src/lib/env-secrets.ts`, which is what the
// SERVER validates the submitted body against. The dashboard is a separate bundle and
// cannot import from `src/`, so they are copied here byte-for-byte and pinned by a textual
// drift test (`tests/unit/chat-secret-mirror.test.ts`). Change the owner, and the test
// fails until this copy follows. Checking them here at all is only so the CARD can say
// what is wrong before a round trip; the check that counts is the server's.
export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const SECRET_FILE_RE = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]*\/){0,3}\.env(?:\.[A-Za-z0-9_-]{1,32})?$/;
export const MAX_SECRET_FIELDS = 8;
export const MAX_SECRET_VALUE_CHARS = 8192;
export const DEFAULT_SECRET_FILE = '.env';

/** Longest command a `run` card will offer. A command past this is a script, and a script
 *  belongs in a file the agent can write and the card can then run. */
export const MAX_RUN_COMMAND_CHARS = 2000;

// Shelf caps. The first four are enforced HERE (a payload the agent sent); the last two are
// enforced by `lib/shelfModel.ts`, which owns how many entries a conversation keeps and how
// many chips one tag line may carry. Both halves degrade loudly, never silently.
export const MAX_PINS_PER_CONVERSATION = 24;
export const MAX_PIN_FACTS = 6;
export const MAX_PIN_LEDE_CHARS = 160;
export const MAX_PIN_DETAIL_CHARS = 4000;
export const MAX_TAG_LABEL_CHARS = 48;
export const MAX_TAGS_PER_LINE = 12;

// ---------------------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** A trimmed, non-empty string capped at `maxLen`, or `null` for anything else — used for
 *  every optional/required string field that isn't given its own validation rule. */
function optStr(v: unknown, maxLen = Infinity): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  return t.length > maxLen ? t.slice(0, maxLen) : t;
}

/** Every byte a browser silently drops before it acts on a URL. Stripped from the WHOLE
 *  string, not just the ends: a tab hidden inside `java\tscript:` is exactly the
 *  obfuscation a naive scheme check misses, and we have to see what the browser sees. */
const CONTROL_OR_WHITESPACE_RE = /[\x00-\x20\x7f]/g;
const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

// ---------------------------------------------------------------------------------------
// Loopback URLs (pin facts only) — the DELIBERATE carve-out to this surface's https-only rule
// ---------------------------------------------------------------------------------------

/** Exactly the hosts a pinned dev-server URL may name, AFTER WHATWG normalization. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The one place `http:` is allowed on this surface: a pin fact naming the dev server the
 * work can be tested on. It is scoped to PIN FACTS on purpose — the `url` ACTION
 * (`chat/chatActions.ts`) stays https-only, because nothing asked for it and a narrower
 * carve-out is a smaller thing to get wrong.
 *
 * The gate is POST-PARSE, and that is a deliberate choice with a consequence worth stating.
 * WHATWG `URL` normalizes every alternative spelling of loopback to the canonical host:
 * `127.1`, `0177.0.0.1`, `0x7f000001`, `2130706433` and the IDNA forms `①27.0.0.1` /
 * `127。0。0。1` all become `127.0.0.1`, and `[0:0:0:0:0:0:0:1]` becomes `[::1]`. Those are
 * therefore ACCEPTED, and that is safe by construction: the browser and the OS opener
 * resolve the identical normalized host we compared against, so an obfuscated spelling of
 * loopback cannot reach anywhere loopback does not. A pre-parse string match would have been
 * the UNSAFE design — it would reject the obfuscated spellings while the browser happily
 * resolved them, which is a filter that only stops honest input.
 *
 * Rejected, each for its own reason:
 *   • any host that does not normalize into {@link LOOPBACK_HOSTS} — `localhost.evil.com`
 *     and `127.0.0.1.evil.com` are ordinary public names that merely LOOK local;
 *   • `0.0.0.0` — it is not loopback, but a connection to it lands on loopback on Linux and
 *     Windows, so it is the one non-loopback host that behaves like one. Rejected by its own
 *     explicit check rather than left to the host compare, so the intent survives a refactor;
 *   • `[::ffff:127.0.0.1]`, which normalizes to `[::ffff:7f00:1]` and so fails the host
 *     compare. That is FAIL-CLOSED ON PURPOSE: an IPv4-mapped IPv6 literal is a form no user
 *     types. Do not "fix" it into the accept list without first re-deriving the safety
 *     argument above for it;
 *   • userinfo (`http://user:pass@localhost/`) — same rule `sanitizeImageSrc` applies;
 *   • protocol-relative `//host`, and any scheme but http/https.
 *
 * `search` and `hash` are STRIPPED (mirroring `sanitizeImageSrc`), and the caller reports it.
 * That is not only tidiness: the hosts this function permits include the dashboard's OWN
 * loopback port, so a pinned chip carrying `?vault=…` or `?token=…` would be a same-origin
 * request the agent authored. A pinned link is an address, never a payload.
 */
export function sanitizeLoopbackUrl(raw: string): { url: string | null; strippedQuery: boolean } {
  const NOTHING = { url: null, strippedQuery: false };
  if (typeof raw !== 'string') return NOTHING;

  // Same strip as sanitizeImageSrc, and for the same reason: the browser drops these bytes
  // before it acts on the URL, so we have to see what it sees.
  const cleaned = raw.replace(CONTROL_OR_WHITESPACE_RE, '');
  if (!cleaned || cleaned.startsWith('//')) return NOTHING;

  const schemeMatch = SCHEME_RE.exec(cleaned);
  if (!schemeMatch) return NOTHING; // a bare `localhost:5173` is a scheme-less path, not a URL
  const scheme = schemeMatch[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return NOTHING;

  let url: URL;
  try {
    url = new URL(cleaned);
  } catch {
    return NOTHING;
  }

  if (url.username || url.password) return NOTHING;
  if (url.hostname === '0.0.0.0') return NOTHING;
  if (!LOOPBACK_HOSTS.has(url.hostname)) return NOTHING;

  const strippedQuery = url.search !== '' || url.hash !== '';
  url.search = '';
  url.hash = '';
  return { url: url.toString(), strippedQuery };
}

// ---------------------------------------------------------------------------------------
// type: "insight"
// ---------------------------------------------------------------------------------------

/** An insight slug. Same grammar the CLI and the API accept, bounded so a runaway string
 *  can never ride into a request path. */
const INSIGHT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const INSIGHT_VIEWS = new Set(['card', 'full']);
/** Pivot axes and filter values are dimension KEYS, not prose — a short, boring grammar. */
const DIM_KEY_RE = /^[A-Za-z0-9 ._:/-]{1,60}$/;

function validateInsight(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const id = typeof obj.id === 'string' ? obj.id.trim().toLowerCase() : '';
  if (!id || !INSIGHT_SLUG_RE.test(id)) {
    notices.push('An insight block was skipped — its "id" is missing or is not an insight slug (lowercase letters, digits and "-").');
    return { view: null, notices };
  }

  const view: InsightViewSpec = { type: 'insight', id };

  if (obj.view !== undefined) {
    if (typeof obj.view === 'string' && INSIGHT_VIEWS.has(obj.view)) {
      view.view = obj.view as InsightViewSpec['view'];
    } else {
      notices.push(`An insight asked for a view this app doesn't have (${JSON.stringify(obj.view)}) — the card was shown instead.`);
    }
  }

  if (isRecord(obj.breakdown)) {
    const b: NonNullable<InsightViewSpec['breakdown']> = {};
    const rows = optStr(obj.breakdown.rows, 60);
    const cols = optStr(obj.breakdown.cols, 60);
    if (rows && DIM_KEY_RE.test(rows)) b.rows = rows;
    if (cols && DIM_KEY_RE.test(cols)) b.cols = cols;
    if (isRecord(obj.breakdown.filter)) {
      const filter: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj.breakdown.filter)) {
        const value = optStr(v, 60);
        if (DIM_KEY_RE.test(k) && value && DIM_KEY_RE.test(value)) filter[k] = value;
      }
      if (Object.keys(filter).length > 0) b.filter = filter;
    }
    if (Object.keys(b).length > 0) view.breakdown = b;
  }

  return { view, notices };
}

// ---------------------------------------------------------------------------------------
// type: "checklist"
// ---------------------------------------------------------------------------------------

const CHECKLIST_ID_RE = /^[a-zA-Z0-9._-]+$/;
const WANTS_VALUES = new Set(['note', 'file', 'secret']);

function validateChecklistItem(raw: unknown): ChecklistItemSpec | null {
  if (!isRecord(raw)) return null;
  const id = optStr(raw.id, 64);
  const text = optStr(raw.text, 400);
  if (!id || !text) return null;

  const item: ChecklistItemSpec = { id, text };
  const hint = optStr(raw.hint, 400);
  if (hint) item.hint = hint;
  if (typeof raw.wants === 'string' && WANTS_VALUES.has(raw.wants)) {
    item.wants = raw.wants as ChecklistItemSpec['wants'];
  }
  return item;
}

function validateChecklist(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const idRaw = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!idRaw || idRaw.length > 64 || !CHECKLIST_ID_RE.test(idRaw)) {
    notices.push('A checklist was skipped — its "id" is missing or contains characters other than letters, digits, ".", "_" and "-".');
    return { view: null, notices };
  }

  const title = optStr(obj.title, 120);
  if (!title) {
    notices.push('A checklist was skipped — it has no title.');
    return { view: null, notices };
  }

  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  let items = rawItems.map(validateChecklistItem).filter((i): i is ChecklistItemSpec => i !== null);
  if (items.length > MAX_CHECKLIST_ITEMS) {
    const extra = items.length - MAX_CHECKLIST_ITEMS;
    items = items.slice(0, MAX_CHECKLIST_ITEMS);
    notices.push(`A checklist had more than ${MAX_CHECKLIST_ITEMS} items — ${extra} were dropped.`);
  }

  const view: ChecklistViewSpec = { type: 'checklist', id: idRaw, title, items };
  const intro = optStr(obj.intro, 2000);
  if (intro) view.intro = intro;
  const submitLabel = optStr(obj.submitLabel, 40);
  if (submitLabel) view.submitLabel = submitLabel;
  return { view, notices };
}

// ---------------------------------------------------------------------------------------
// type: "secret"
// ---------------------------------------------------------------------------------------

/** Same id grammar as a checklist's, and for the same reason: it is part of a DOM id and a
 *  React key, and a value that can carry separators is a value that can collide. */
const SECRET_ID_RE = /^[a-zA-Z0-9._-]+$/;

function validateSecretField(raw: unknown, notices: string[]): SecretFieldSpec | null {
  if (!isRecord(raw)) return null;
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key) return null;
  if (!ENV_KEY_RE.test(key)) {
    notices.push(`A secret field was dropped — "${key.slice(0, 40)}" is not a valid environment variable name.`);
    return null;
  }
  const field: SecretFieldSpec = { key };
  const label = optStr(raw.label, 80);
  if (label) field.label = label;
  const hint = optStr(raw.hint, 400);
  if (hint) field.hint = hint;
  return field;
}

/**
 * A secret card survives validation only when it can actually DO its job: a title to say
 * what is being asked for, at least one well-formed key, and a destination file this app is
 * willing to write. Every one of those failures is a notice rather than a silent drop —
 * a card that vanishes leaves the user staring at a sentence asking them to paste a token
 * into a field that is not there, which is the one outcome worse than no card at all.
 */
function validateSecret(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const idRaw = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!idRaw || idRaw.length > 64 || !SECRET_ID_RE.test(idRaw)) {
    notices.push('A secret card was skipped — its "id" is missing or contains characters other than letters, digits, ".", "_" and "-".');
    return { view: null, notices };
  }

  const title = optStr(obj.title, 120);
  if (!title) {
    notices.push('A secret card was skipped — it has no title, so nothing would say what the value is for.');
    return { view: null, notices };
  }

  // Absent is the documented default and stays silent; a file this surface will not write
  // is loud, because the alternative is a card that looks fine and fails on submit.
  let file = DEFAULT_SECRET_FILE;
  if (obj.file !== undefined) {
    const raw = typeof obj.file === 'string' ? obj.file.trim().replace(/^\.\//, '') : '';
    if (raw && SECRET_FILE_RE.test(raw) && !raw.includes('..')) file = raw;
    else {
      notices.push(`A secret card asked to write ${JSON.stringify(obj.file)} — a secret can only go into a .env-family file inside the project, so ${DEFAULT_SECRET_FILE} was used.`);
    }
  }

  const rawFields = Array.isArray(obj.fields) ? obj.fields : [];
  let fields = rawFields
    .map((f) => validateSecretField(f, notices))
    .filter((f): f is SecretFieldSpec => f !== null);
  if (fields.length > MAX_SECRET_FIELDS) {
    const extra = fields.length - MAX_SECRET_FIELDS;
    fields = fields.slice(0, MAX_SECRET_FIELDS);
    notices.push(`A secret card had more than ${MAX_SECRET_FIELDS} fields — ${extra} were dropped.`);
  }
  if (fields.length === 0) {
    notices.push('A secret card was skipped — it names no environment variable to write.');
    return { view: null, notices };
  }

  const view: SecretViewSpec = { type: 'secret', id: idRaw, title, file, fields };
  if (typeof obj.app === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(obj.app)) {
    view.app = obj.app;
    // eslint-disable-next-line no-control-regex
    if (typeof obj.project === 'string' && obj.project.trim() && obj.project.length <= 64 && !/[\u0000-\u001f\u007f]/.test(obj.project)) view.project = obj.project;
  }
  const intro = optStr(obj.intro, 2000);
  if (intro) view.intro = intro;
  const submitLabel = optStr(obj.submitLabel, 40);
  if (submitLabel) view.submitLabel = submitLabel;
  return { view, notices };
}

// ---------------------------------------------------------------------------------------
// type: "run"
// ---------------------------------------------------------------------------------------

const RUN_ID_RE = /^[a-zA-Z0-9._-]+$/;
/** A relative directory inside the project. No `..`, no absolute path, no `~`. */
const RUN_CWD_RE = /^(?:[A-Za-z0-9_.][A-Za-z0-9._-]*)(?:\/[A-Za-z0-9_.][A-Za-z0-9._-]*){0,7}$/;

/**
 * What is NOT checked here, deliberately: the command itself, beyond its length and that it
 * is one line. There is no safe-command list to write — the string is a shell command, it is
 * shown to the user in full before anything happens, and nothing runs until they press ▶.
 * A validator that rejected `rm` and allowed `npm run deploy` would be theatre: it would
 * block nothing an agent could not spell another way, while teaching the user that the
 * surface had vetted the command for them. The gate is the human and the PTY's own
 * desktop+loopback boundary, and it is stated rather than implied.
 *
 * A NEWLINE is the one thing refused, and not for safety: a multi-line payload in a card
 * whose whole job is to show you exactly what will run would hide its own tail below the
 * first line. That is a legibility rule.
 */
function validateRun(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const idRaw = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!idRaw || idRaw.length > 64 || !RUN_ID_RE.test(idRaw)) {
    notices.push('A run card was skipped — its "id" is missing or contains characters other than letters, digits, ".", "_" and "-".');
    return { view: null, notices };
  }

  const command = typeof obj.command === 'string' ? obj.command.trim() : '';
  if (!command) {
    notices.push('A run card was skipped — it has no command to run.');
    return { view: null, notices };
  }
  if (command.length > MAX_RUN_COMMAND_CHARS) {
    notices.push(`A run card was skipped — its command is longer than ${MAX_RUN_COMMAND_CHARS} characters. Write it to a script and run that.`);
    return { view: null, notices };
  }
  if (/[\r\n]/.test(command)) {
    notices.push('A run card was skipped — its command spans several lines, and a card must show in full what it is about to run. Write it to a script and run that.');
    return { view: null, notices };
  }

  const view: RunViewSpec = { type: 'run', id: idRaw, command };
  const why = optStr(obj.why, 400);
  if (why) view.why = why;
  if (obj.cwd !== undefined) {
    const raw = typeof obj.cwd === 'string' ? obj.cwd.trim().replace(/^\.\//, '').replace(/\/+$/, '') : '';
    if (raw && raw !== '.' && RUN_CWD_RE.test(raw) && !raw.split('/').includes('..')) view.cwd = raw;
    else if (raw && raw !== '.') {
      notices.push(`A run card asked to run in ${JSON.stringify(obj.cwd)} — only a directory inside the project is allowed, so the project root was used.`);
    }
  }
  return { view, notices };
}

// ---------------------------------------------------------------------------------------
// type: "mcp"
// ---------------------------------------------------------------------------------------

const MCP_CARD_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const MAX_MCP_CARD_SERVERS = 8;
/** The server's `isUsableServerName` (lib/mcpWire.ts): free-form, but never an option or a
 *  control character. */
// eslint-disable-next-line no-control-regex
const MCP_NAME_CONTROL = /[\x00-\x1f\x7f]/;

function validateMcp(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!MCP_CARD_ID_RE.test(id)) {
    notices.push('An MCP card was skipped — its "id" is missing or contains characters other than letters, digits, ".", "_" and "-".');
    return { view: null, notices };
  }
  const raw = Array.isArray(obj.servers) ? obj.servers : [];
  const servers: string[] = [];
  for (const n of raw) {
    const name = typeof n === 'string' ? n.trim() : '';
    if (!name || name.length > 200 || name.startsWith('-') || MCP_NAME_CONTROL.test(name)) continue;
    if (!servers.includes(name)) servers.push(name);
  }
  if (!servers.length) {
    notices.push('An MCP card was skipped — it names no server to connect.');
    return { view: null, notices };
  }
  if (servers.length > MAX_MCP_CARD_SERVERS) {
    notices.push(`An MCP card was skipped — it names more than ${MAX_MCP_CARD_SERVERS} servers.`);
    return { view: null, notices };
  }
  if (servers.length < raw.length) notices.push('An MCP card dropped a server name it could not use.');
  const view: McpViewSpec = { type: 'mcp', id, servers };
  const why = optStr(obj.why, 160);
  if (why) view.why = why;
  return { view, notices };
}

// ---------------------------------------------------------------------------------------
// type: "pin"
// ---------------------------------------------------------------------------------------

/** The same grammar {@link CHECKLIST_ID_RE} uses, and for the same reason rather than by
 *  accident: both ids become part of a `localStorage` key built by joining hex-encoded
 *  parts, so neither may contain the separators those keys join on. Kept as its own constant
 *  so a future change to one surface's ids can't silently move the other's. */
const PIN_ID_RE = /^[a-zA-Z0-9._-]+$/;
const PIN_WEIGHTS = new Set(['tag', 'row']);
/**
 * The longest a task slug may be — derived, not chosen: a task document is `<slug>.md`
 * under `_dream_context/state/`, a filename caps at 255 bytes, and the grammars below admit
 * ASCII only, so 252 is exactly "every slug that can name a real task file".
 *
 * ── Why it is derived (owner report 2026-09-19) ───────────────────────────────────────
 * The two gates a task slug passes through on this surface — this one and `develop`'s in
 * `chat/chatActions.ts` — both used to carry a GUESSED ceiling (120 here, 64 there). Task
 * names are sentence-style and `slugify` (src/lib/id.ts) truncates nothing, so both guesses
 * sat below the real distribution: 64 dropped 63% of the Plan → Develop hand-off buttons
 * the agent actually wrote, and 120 still dropped this project's 22 longest task
 * slugs. One constant, shared by both gates, so neither can drift below reality
 * again.
 */
export const MAX_SLUG_CHARS = 252;

/** One fact, or null when it has no label to show. A rejected `url` costs the fact its LINK,
 *  never its label — a dropped link is a chip you can't click, a dropped fact is one you
 *  can't read. */
function validatePinFact(raw: unknown, counts: { clamped: number; badUrl: number; stripped: number }): PinFactSpec | null {
  if (!isRecord(raw)) return null;
  const rawLabel = optStr(raw.label);
  if (!rawLabel) return null;

  const label = rawLabel.length > MAX_TAG_LABEL_CHARS ? rawLabel.slice(0, MAX_TAG_LABEL_CHARS) : rawLabel;
  if (label !== rawLabel) counts.clamped++;

  const fact: PinFactSpec = { label };
  if (raw.marker === true) fact.marker = true;

  if (typeof raw.url === 'string' && raw.url.trim()) {
    const { url, strippedQuery } = sanitizeLoopbackUrl(raw.url);
    if (!url) counts.badUrl++;
    else {
      fact.url = url;
      if (strippedQuery) counts.stripped++;
    }
  }
  return fact;
}

function validatePin(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const idRaw = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!idRaw || idRaw.length > 64 || !PIN_ID_RE.test(idRaw)) {
    notices.push('A pin was skipped — its "id" is missing or contains characters other than letters, digits, ".", "_" and "-".');
    return { view: null, notices };
  }

  // A drop is read BEFORE anything else, and it wins whatever rode along with it. A payload
  // that says "remove this" and also carries facts is an agent contradicting itself, and the
  // half worth honouring is the removal: the defect this field exists to end is a pin that
  // cannot be taken down, so it must not be defeated by a stray leftover key. What the drop
  // does NOT do is invent state — `facts` is empty and `weight` is the default, because a
  // retired pin is never rendered (see `shelfModel.foldViews`).
  if (obj.drop !== undefined) {
    if (obj.drop === true) {
      const carried = ['facts', 'lede', 'detail'].filter((k) => obj[k] !== undefined);
      if (carried.length > 0) {
        notices.push(`A pin asked to be dropped and also carried ${carried.join(', ')} — it was dropped and the rest ignored. A drop takes an "id" and nothing else.`);
      }
      return { view: { type: 'pin', id: idRaw, weight: 'tag', facts: [], drop: true }, notices };
    }
    if (obj.drop !== false) {
      notices.push(`A pin's "drop" was ${JSON.stringify(obj.drop)}, which is neither true nor false — it was ignored and the pin read as an ordinary one.`);
    }
  }

  // Absent `weight` is the documented default, so it is silent; a weight this app doesn't
  // have is a promise it can't keep, so it is not.
  let weight: PinWeight = 'tag';
  if (obj.weight !== undefined) {
    if (typeof obj.weight === 'string' && PIN_WEIGHTS.has(obj.weight)) weight = obj.weight as PinWeight;
    else notices.push(`A pin asked for a weight this app doesn't have (${JSON.stringify(obj.weight)}) — it was shown as a tag.`);
  }

  const counts = { clamped: 0, badUrl: 0, stripped: 0 };
  const rawFacts = Array.isArray(obj.facts) ? obj.facts : [];
  let facts = rawFacts.map((f) => validatePinFact(f, counts)).filter((f): f is PinFactSpec => f !== null);
  if (facts.length > MAX_PIN_FACTS) {
    const extra = facts.length - MAX_PIN_FACTS;
    facts = facts.slice(0, MAX_PIN_FACTS);
    notices.push(`A pin had more than ${MAX_PIN_FACTS} facts — ${extra} were dropped.`);
  }
  if (counts.clamped > 0) {
    notices.push(`A pin had ${counts.clamped} fact label(s) longer than ${MAX_TAG_LABEL_CHARS} characters — they were shortened.`);
  }
  if (counts.badUrl > 0) {
    notices.push(`A pin had ${counts.badUrl} fact URL(s) that aren't allowed — a pinned link must be https, or http on localhost / 127.0.0.1 / [::1]. The fact is still shown, without the link.`);
  }
  if (counts.stripped > 0) {
    notices.push("A pinned URL's query string was removed — a pinned link is an address, not a payload.");
  }

  const view: PinViewSpec = { type: 'pin', id: idRaw, weight, facts };

  const ledeRaw = optStr(obj.lede);
  if (ledeRaw) {
    view.lede = ledeRaw.length > MAX_PIN_LEDE_CHARS ? ledeRaw.slice(0, MAX_PIN_LEDE_CHARS) : ledeRaw;
    if (view.lede !== ledeRaw) notices.push(`A pin's lede was longer than ${MAX_PIN_LEDE_CHARS} characters — it was shortened.`);
  }
  const detailRaw = optStr(obj.detail);
  if (detailRaw) {
    view.detail = detailRaw.length > MAX_PIN_DETAIL_CHARS ? detailRaw.slice(0, MAX_PIN_DETAIL_CHARS) : detailRaw;
    if (view.detail !== detailRaw) notices.push(`A pin's detail was longer than ${MAX_PIN_DETAIL_CHARS} characters — it was shortened.`);
  }
  // `ledeClamped` is never copied across, whatever the agent sent: it means "the SHELF cut
  // this line", and only the shelf may say so. See PinViewSpec's field doc.

  if (facts.length === 0 && !view.lede && !view.detail) {
    notices.push('A pin was skipped — it has no facts, lede or detail to show.');
    return { view: null, notices };
  }
  return { view, notices };
}

// ---------------------------------------------------------------------------------------
// type: "agent-thread"
// ---------------------------------------------------------------------------------------

/**
 * MIRROR of `isSafeAutomationSlug` (`src/lib/automations/store.ts`) — lowercase, no doubled
 * or trailing dash. The dashboard is a separate bundle and cannot import from `src/`, so the
 * shape is copied. The check that COUNTS is the server's (the slug is a path segment there);
 * this one exists so a malformed slug is a notice under the message rather than a dead card
 * after a round trip.
 */
const AGENT_SLUG_RE = /^[a-z0-9](?:-?[a-z0-9]+)*$/;
/** An exact ISO round-trip, the same rule the reply route applies to a `runId`. */
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Keys that would mean the agent is ASSERTING the thread's content instead of naming it. */
const ASSERTED_THREAD_KEYS = ['entries', 'text', 'messages'] as const;

export const MIN_AGENT_THREAD_LIMIT = 1;
export const MAX_AGENT_THREAD_LIMIT = 20;

function validateAgentThread(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const slug = typeof obj.slug === 'string' ? obj.slug.trim() : '';
  if (!slug || !AGENT_SLUG_RE.test(slug)) {
    notices.push('An agent-thread block was skipped — its "slug" is missing or is not an agent slug.');
    return { view: null, notices };
  }

  // Loud, not silent. The
  // thread is read from disk, so an agent that wrote out the exchange would otherwise be
  // left believing the card shows what it typed.
  if (ASSERTED_THREAD_KEYS.some((k) => obj[k] !== undefined)) {
    notices.push('An agent-thread block supplied its own contents — they were ignored. The thread is read from the agent\'s own channel on disk.');
  }

  const view: AgentThreadViewSpec = { type: 'agent-thread', slug };

  // A bad `run` costs the card its RUN, never its existence — the precedent `validatePinFact`
  // sets for a rejected url. The card falls back to the agent's newest run, which is the
  // same thing an omitted `run` asks for.
  if (obj.run !== undefined) {
    const run = typeof obj.run === 'string' ? obj.run.trim() : '';
    if (run && ISO_RE.test(run)) view.run = run;
    else notices.push('An agent-thread block named a "run" that is not an ISO timestamp — it was ignored, and the newest run is shown.');
  }

  if (obj.limit !== undefined) {
    const raw = typeof obj.limit === 'number' && Number.isFinite(obj.limit) ? Math.floor(obj.limit) : null;
    if (raw === null) {
      notices.push('An agent-thread block\'s "limit" was not a number — it was ignored.');
    } else {
      const clamped = Math.min(MAX_AGENT_THREAD_LIMIT, Math.max(MIN_AGENT_THREAD_LIMIT, raw));
      view.limit = clamped;
      if (clamped !== raw) {
        notices.push(`An agent-thread block asked for ${raw} entries — it was clamped to ${clamped}.`);
      }
    }
  }

  return { view, notices };
}

// ---------------------------------------------------------------------------------------
// type: "automation"
// ---------------------------------------------------------------------------------------

/** Keys that would mean the agent is DESCRIBING the automation instead of naming it. */
const ASSERTED_AUTOMATION_KEYS = ['title', 'text', 'schedule', 'does', 'approved', 'access'] as const;

function validateAutomation(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const slug = typeof obj.slug === 'string' ? obj.slug.trim() : '';
  if (!slug || !AGENT_SLUG_RE.test(slug)) {
    notices.push('An automation block was skipped — its "slug" is missing or is not an automation slug.');
    return { view: null, notices };
  }
  if (ASSERTED_AUTOMATION_KEYS.some((k) => obj[k] !== undefined)) {
    notices.push('An automation block described the automation itself — that was ignored. The card reads it from the automation\'s own file.');
  }
  return { view: { type: 'automation', slug }, notices };
}

// ---------------------------------------------------------------------------------------
// type: "app-request"
// ---------------------------------------------------------------------------------------

/** The card's proposal id (a UUID, `crypto.randomUUID` in src/lib/assistant/proposals.ts). */
const APP_REQUEST_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ASSERTED_APP_REQUEST_KEYS = ['title', 'text', 'app', 'lines', 'action', 'approved'] as const;

function validateAppRequest(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!APP_REQUEST_ID_RE.test(id)) {
    notices.push('An app-request block was skipped — its "id" is missing or is not a card id (`dreamcontext apps … --ask` prints the block).');
    return { view: null, notices };
  }
  if (ASSERTED_APP_REQUEST_KEYS.some((k) => obj[k] !== undefined)) {
    notices.push('An app-request block described the request itself — that was ignored. The card reads it from the server.');
  }
  return { view: { type: 'app-request', id }, notices };
}

// ---------------------------------------------------------------------------------------
// type: "learned"
// ---------------------------------------------------------------------------------------

/** MIRROR of `RULE_ID_RE` (`src/lib/rules-store.ts`): 10 base-32 characters. */
const LEARNED_ID_RE = /^[a-z2-7]{10}$/;
/** MIRROR of `newEventId` (`src/lib/rules-store.ts`): 12 base-32 characters. */
const LEARNED_EID_RE = /^[a-z2-7]{12}$/;
/** Keys that would mean the agent is DESCRIBING the rule instead of naming it. */
const ASSERTED_LEARNED_KEYS = ['headline', 'text', 'title', 'quote', 'status', 'scope'] as const;

function validateLearned(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!LEARNED_ID_RE.test(id)) {
    notices.push('A learned block was skipped — its "id" is missing or is not a rule id (the LEARNED line of `dreamcontext learn` prints it).');
    return { view: null, notices };
  }
  if (ASSERTED_LEARNED_KEYS.some((k) => obj[k] !== undefined)) {
    notices.push('A learned block described the rule itself — that was ignored. The card reads it from the rules store.');
  }
  const eid = typeof obj.eid === 'string' ? obj.eid.trim() : '';
  // A malformed eid only loses the change: the rule card still draws.
  return { view: LEARNED_EID_RE.test(eid) ? { type: 'learned', id, eid } : { type: 'learned', id }, notices };
}

/**
 * `type: "checkout"` — a path, or a withdrawal. Anything else is a notice, because a block
 * that says neither is an agent that meant to move the shelf and did not.
 */
function validateCheckout(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  if (obj.reset === true) return { view: { type: 'checkout', path: null, reset: true }, notices };

  const path = optStr(obj.path, 1024);
  if (!path) {
    notices.push('A checkout block was skipped — it needs an absolute "path", or "reset": true.');
    return { view: null, notices };
  }
  if (!path.startsWith('/')) {
    notices.push(`A checkout block was skipped — "${path}" is not an absolute path.`);
    return { view: null, notices };
  }
  return { view: { type: 'checkout', path, reset: undefined }, notices };
}

/** The longest tab name an agent may set — the tab strip clips well before this anyway. */
export const MAX_TAB_TITLE = 48;

/**
 * A slug read as a name: `her-ders-ve-program` -> `Her ders ve program`. Only a title that is
 * NOTHING but hyphen- or underscore-joined words, so "Plan → Develop" or "e-posta ayarları"
 * keep their punctuation. The owner (2026-09-27): a tab name must read, not drown in dashes.
 */
export function unslug(t: string): string {
  if (!/^[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)+$/u.test(t)) return t;
  const words = t.replace(/[-_]+/g, ' ');
  return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}

/**
 * One line, no wrapping quotes or markdown emphasis, no trailing period, slug dashes turned
 * into spaces ({@link unslug}), at most
 * {@link MAX_TAB_TITLE} characters cut on a word boundary. `null` when nothing usable is left.
 */
export function cleanTabTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let t = raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^["'`*_#]+/, '').replace(/["'`*_.]+$/, '').trim();
  t = unslug(t);
  if (t.length > MAX_TAB_TITLE) {
    const cut = t.slice(0, MAX_TAB_TITLE);
    const space = cut.lastIndexOf(' ');
    t = (space > MAX_TAB_TITLE / 2 ? cut.slice(0, space) : cut).trim();
  }
  return t.length >= 2 ? t : null;
}

/** `type: "title"` — a name, or a notice: a block with no usable text meant to rename the tab
 *  and did not, and the agent should hear that rather than believe it worked. */
function validateTitle(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  const text = cleanTabTitle(obj.text);
  if (!text) {
    notices.push('A title block was skipped — it needs a short "text".');
    return { view: null, notices };
  }
  return { view: { type: 'title', text }, notices };
}

/** `type: "voice"` — `on` must be a boolean: a block that says neither did not switch anything,
 *  and the agent should hear that. */
function validateVoice(obj: Record<string, unknown>, notices: string[]): { view: ChatViewSpec | null; notices: string[] } {
  if (typeof obj.on !== 'boolean') {
    notices.push('A voice block was skipped — it needs "on": true or false.');
    return { view: null, notices };
  }
  return { view: { type: 'voice', on: obj.on }, notices };
}

// ---------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------

/**
 * Validate one `dream-view` fence body. Never throws: invalid JSON, `null`, an array, an
 * unrecognized `type`, or any cap breach all resolve to `{ view: null, notices }` rather
 * than an exception — this runs on every render commit of a still-streaming message.
 */
export function parseViewBlock(json: string): { view: ChatViewSpec | null; notices: string[] } {
  const notices: string[] = [];
  try {
    const sizeBytes = byteLength(json);
    if (sizeBytes > MAX_VIEW_BYTES) {
      notices.push(`A dream-view block was skipped — it is ${sizeBytes} bytes, over the ${MAX_VIEW_BYTES / 1024}KB limit.`);
      return { view: null, notices };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      notices.push("A dream-view block was skipped — it isn't valid JSON.");
      return { view: null, notices };
    }

    if (!isRecord(parsed)) {
      const got = parsed === null ? 'null' : Array.isArray(parsed) ? 'an array' : typeof parsed;
      notices.push(`A dream-view block was skipped — it must be a JSON object, not ${got}.`);
      return { view: null, notices };
    }

    switch (parsed.type) {
      case 'insight': return validateInsight(parsed, notices);
      case 'checklist': return validateChecklist(parsed, notices);
      case 'secret': return validateSecret(parsed, notices);
      case 'run': return validateRun(parsed, notices);
      case 'mcp': return validateMcp(parsed, notices);
      case 'pin': return validatePin(parsed, notices);
      // Retired 2026-10-31. Old transcripts and sessions still on the old briefing carry these
      // blocks: they read as nothing at all, never as the "unknown view" notice below.
      case 'progress': return { view: null, notices };
      case 'checkout': return validateCheckout(parsed, notices);
      case 'agent-thread': return validateAgentThread(parsed, notices);
      case 'title': return validateTitle(parsed, notices);
      case 'automation': return validateAutomation(parsed, notices);
      case 'learned': return validateLearned(parsed, notices);
      case 'app-request': return validateAppRequest(parsed, notices);
      case 'voice': return validateVoice(parsed, notices);
      default:
        notices.push(`This answer asked for a view type this app doesn't have (${JSON.stringify(parsed.type ?? null)}).`);
        return { view: null, notices };
    }
  } catch {
    // Defense in depth — none of the above should throw, but a payload this data-driven
    // never gets to blank the message it's attached to.
    notices.push('A dream-view block was skipped — it could not be processed.');
    return { view: null, notices };
  }
}
