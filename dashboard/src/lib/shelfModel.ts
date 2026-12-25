/**
 * The pinned shelf's rules — what occupies the one open row, what demotes to a tag, what
 * folds, and what a re-sent `id` does. Every rule the shelf has lives here.
 *
 * PURE by construction: no React, no DOM, no `api/client`, no `Date.now()`. Two reasons,
 * and the second is the load-bearing one:
 *   • root vitest runs under the plain Node environment (there is no jsdom in this repo), so
 *     logic that lives in a component is logic no unit test can reach — and the shelf's
 *     rules are exactly the kind that must not be verified by eye;
 *   • the ceiling is a SAFETY property. "No sequence of agent blocks, however many pins it
 *     sends, produces a third row" is only true if one function decides it, and that
 *     function is `layoutShelf`.
 *
 * ── The four rules this file encodes (board: knowledge/diagrams/product/chat-pinned-surface) ──
 *   WEIGHT     A pin ASKS for `tag` or `row`; the surface may demote. `effectiveWeight`.
 *   CEILING    Two rows, hard, and the tag line counts as one — so at most ONE open row.
 *              `layoutShelf` returns a single `row`, never a list.
 *   OVERFLOW   Past the ceiling the oldest ROW demotes to a `⌃` tag. Tags themselves never
 *              overflow: they are always visible, and the tag area wraps to as many lines as
 *              it needs.
 *   EXPANSION  A user-opened detail may pass the ceiling (the ceiling binds what the AGENT
 *              can force, not what the USER opens), capped at `SHELF_DETAIL_PANE_FRACTION`
 *              of the pane and scrolling inside itself past that.
 *
 * ── There is no tag fold, and that is a decision, not an omission ────────────────────────
 * An earlier cut folded tags past the line's width behind a `+N` chip, with the count as the
 * affordance. Live testing killed it (owner, 2026-08-23): a fact you have to press a button
 * to see is not a pinned fact, and the measurement that decided WHEN to fold misfired at full
 * width — four tags hidden behind a lone `−4` chip on a line with room to spare. Wrapping has
 * neither failure mode: nothing to measure, nothing to get wrong, nothing hidden. The tag area
 * costs a second line when it needs one, and the tag line is BELOW the rows, so growing it
 * moves nothing the user was reading. `foldAt` and `overflowTags` are gone — do not
 * reintroduce a fold without re-deriving why the count would be better than the fact.
 */
import {
  MAX_PIN_LEDE_CHARS, MAX_PINS_PER_CONVERSATION, MAX_TAG_LABEL_CHARS,
  type ChatViewSpec, type PinWeight,
} from './chatViewSpec';

// ---------------------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------------------

export interface ShelfFact {
  label: string;
  /** Already through `sanitizeLoopbackUrl` (agent facts) or server-derived. */
  url?: string;
  /** A state, not a value — rendered as the design's `.pin-chip.is-marker`. */
  marker?: boolean;
  /** Which glyph the chip draws, when it draws one. */
  icon?: 'branch' | 'worktree' | 'link';
  /** The chip's hover title — the full sentence a 48-character label had to abbreviate. Set
   *  only on server-derived facts, where the label is a compression of a state the user may
   *  want spelled out ("the main checkout is on X, not Y"). */
  note?: string;
  /** Something about this fact DISAGREES with itself and the user should see it without
   *  hovering — today, only: the writes are landing in another checkout. Drawn as a tone on
   *  the chip, never as extra text; the sentence stays in `note`. A `title` tooltip alone was
   *  not enough, because a warning nobody can see on screen is a warning nobody gets. */
  warn?: boolean;
  /** The raw values this fact ALREADY states, for {@link layoutShelf}'s duplicate suppression.
   *  A branch name and a worktree name, not the composed label — an agent pin that restates
   *  either of them is the same information twice. See `restates`. */
  claims?: string[];
}

/**
 * One thing the shelf is holding. `updatedAt` is supplied by the caller (never read from a
 * clock in here) and is what orders demotion: the newest row-weight pin keeps the row, the
 * rest demote oldest-first.
 */
export type ShelfEntry =
  | {
      kind: 'pin';
      id: string;
      weight: PinWeight;
      facts: ShelfFact[];
      lede?: string;
      detail?: string;
      /** Set ONLY here, by `foldViews` → `clampLede`. Never carried over from the agent. */
      ledeClamped?: boolean;
      updatedAt: number;
    };

export interface ShelfTag {
  /** Unique within one layout — used as the render key. */
  id: string;
  label: string;
  url?: string;
  marker?: boolean;
  icon?: ShelfFact['icon'];
  /** See {@link ShelfFact.warn}. */
  warn?: boolean;
  /** The chip's hover title. See {@link ShelfFact.note}. */
  note?: string;
  /** This tag is a row that lost the slot: it carries `⌃` and clicking promotes it back. */
  demoted?: boolean;
  /** Server-derived session facts are NOT dismissable — a polled fact would return on the
   *  next tick, so an `×` on it would be a button that doesn't work. */
  dismissable: boolean;
}

export interface ShelfLayout {
  /** At most ONE. This is the ceiling, expressed as a type rather than as a check. */
  row: ShelfEntry | null;
  /** The tag line, in render order: server facts, then agent facts, then demoted rows.
   *  ALL of them — nothing is held back. The renderer wraps rather than folding. */
  tags: ShelfTag[];
  /** Entries that lost the row slot, oldest first. */
  demotedIds: string[];
  notices: string[];
}

/** Rows the shelf may occupy INCLUDING the tag line — so exactly one may open above it. */
export const SHELF_MAX_ROWS = 2;

/** Share of the PANE height a user-opened detail may occupy before it scrolls inside itself.
 *  Applied by measuring `.chat-pane` and writing `--pin-detail-max`: `cqh` cannot be used
 *  because no ancestor declares a size container (`.chat-pane` declares none; `.agent-pane`
 *  is `inline-size` only). Same idiom as the composer's own `COMPOSER_PANE_FRACTION`. */
export const SHELF_DETAIL_PANE_FRACTION = 0.4;

/**
 * Share of the PANE height the wrapped tag area may occupy before it scrolls inside itself.
 *
 * Tags never fold and never hide behind a count — but wrapping is unbounded, and measured on a
 * 470px pane an expanded detail plus ~29 tags pushed the composer past the bottom edge. The
 * composer outranks the tag area: a composer you cannot reach is a worse failure than a tag
 * you have to scroll to. In the ordinary one-to-three-row case this never engages.
 */
export const SHELF_TAGS_PANE_FRACTION = 0.25;

// ---------------------------------------------------------------------------------------
// Weight — a request, not a command
// ---------------------------------------------------------------------------------------

/**
 * What this entry ACTUALLY renders as, whatever it asked for.
 *
 * A `row` earns its row by having something a row is for: prose to open (`detail`), or a
 * lede too long to sit in a chip. A `row` carrying neither is a tag wearing a row's clothes,
 * and honouring it would spend the whole two-row ceiling on a label — which is precisely how
 * the tag line gets pushed off screen.
 */
export function effectiveWeight(e: ShelfEntry): PinWeight {
  if (e.weight !== 'row') return 'tag';
  if (e.detail) return 'row';
  // "Tag-sized" is not a new number: it is exactly what a tag chip can hold.
  return e.lede && e.lede.length > MAX_TAG_LABEL_CHARS ? 'row' : 'tag';
}

/**
 * A one-line lede cut from prose, and an honest flag saying it was cut.
 *
 * Cuts at the first line break too, not only at the character budget: a pin whose detail
 * opens with a short heading has a natural lede, and running the two together would produce
 * a line that reads as one sentence and isn't.
 */
export function clampLede(text: string): { lede: string; clamped: boolean } {
  const trimmed = text.trim();
  const firstBreak = trimmed.indexOf('\n');
  const firstLine = firstBreak === -1 ? trimmed : trimmed.slice(0, firstBreak).trim();
  if (firstLine.length <= MAX_PIN_LEDE_CHARS) {
    return { lede: firstLine, clamped: firstLine.length < trimmed.length };
  }
  return { lede: firstLine.slice(0, MAX_PIN_LEDE_CHARS).trimEnd(), clamped: true };
}

// ---------------------------------------------------------------------------------------
// The checkout — ONE fact, never two
// ---------------------------------------------------------------------------------------

/** The half of the server's `SessionFacts` the chip is composed from. Declared structurally
 *  rather than imported so this file keeps its no-dependencies-but-chatViewSpec shape. */
export interface CheckoutFacts {
  branch: string | null;
  defaultBranch: string | null;
  worktree: boolean;
  worktreeName: string | null;
  isRepo: boolean;
  /** Writes are landing in a different governed checkout than the one this chip names
   *  (`src/lib/session-edits.ts`). Optional so a server that predates the field, and every
   *  existing test, still composes a chip. */
  elsewhere?: { name: string; count: number } | null;
}

/** `worktree-run-progress-live` for `run-progress-live`, and the bare name — the two spellings
 *  `EnterWorktree` and a hand-rolled `git worktree add` produce. Either means the branch tells
 *  the user nothing the worktree's name has not already told them. */
function branchImpliedBy(branch: string, worktreeName: string): boolean {
  return branch === worktreeName || branch === `worktree-${worktreeName}`;
}

function cap(label: string): string {
  return label.length > MAX_TAG_LABEL_CHARS
    ? `${label.slice(0, MAX_TAG_LABEL_CHARS - 1)}…`
    : label;
}

/**
 * The ONE chip that says which checkout this session is acting on, or `null` when there is
 * nothing to say (not a repo, or a detached/unborn HEAD outside a worktree).
 *
 * ── Why this is one fact and used to be two ───────────────────────────────────────────
 * The shelf used to push a branch chip AND a worktree chip, which in the ordinary case is the
 * same word twice: `⑂ worktree-run-progress-live` beside `⊞ run-progress-live`. The owner's
 * verdict on 2026-08-25 was "iki branch gösterimi saçma" — two branch displays is silly — and
 * it was silly before any agent pinned anything. So the composition is:
 *
 *   linked worktree, branch implied  → `run-progress-live`            (worktree glyph, marker)
 *   linked worktree, branch its own  → `eur-multicurrency · feat/eur-multicurrency`
 *   main checkout, on the default    → `main`                         (branch glyph)
 *   main checkout, off the default   → `feat/shelf-pin-drop`          (branch glyph, MARKER)
 *
 * ── Why the last row carries the marker ───────────────────────────────────────────────
 * That is the state the owner MISREAD: shown a bare `feat/shelf-pin-drop`, they read "you are
 * in a different worktree" — because a branch name alone does not say which checkout it belongs
 * to, and a leftover feature branch on the main checkout looks exactly like a worktree's. The
 * marker distinguishes "this is the resting state" from "somebody left this here", the glyph
 * distinguishes main checkout from worktree, and `note` spells out in words what a 48-character
 * label cannot. When `defaultBranch` is unknown there is no marker: an unprovable warning is
 * worse than none.
 */
export function checkoutFact(f: CheckoutFacts): ShelfFact | null {
  if (!f.isRepo) return null;

  const fact = checkoutChip(f);
  if (!fact || !f.elsewhere) return fact;

  // The DISAGREEMENT, appended rather than substituted: the chip goes on saying which checkout
  // this session is in — that reading is still true — and the note adds where the writes
  // actually went. The label is deliberately untouched. A chip that renamed itself off an
  // inferred signal would be the auto-follow this was chosen instead of (2026-08-28), and the
  // user would have no way to tell a measured checkout from a guessed one.
  const { name, count } = f.elsewhere;
  // `marker` is deliberately NOT set here. It means "a state, not a value" and carries the
  // design's uppercase, transparent treatment — borrowed for the warning it RETYPESET the chip
  // (`feat/pin-surface` became `FEAT/PIN-SURFACE`, caught by the screenshot, 2026-08-28). A
  // warning is a tone on the same chip, not a different kind of chip.
  return {
    ...fact,
    warn: true,
    note: `${fact.note} ${count} ${count === 1 ? 'write has' : 'writes have'} landed in ${name} this session, which is not this checkout — the agent can correct the chip with a checkout block, or this is work it has not declared.`,
  };
}

/** The chip itself, before the write-location warning is folded in. */
function checkoutChip(f: CheckoutFacts): ShelfFact | null {
  if (f.worktree) {
    const name = f.worktreeName || 'worktree';
    const implied = !f.branch || branchImpliedBy(f.branch, name);
    const fact: ShelfFact = {
      label: cap(implied ? name : `${name} · ${f.branch}`),
      marker: true,
      icon: 'worktree',
      note: f.branch
        ? `Linked worktree "${name}", on branch ${f.branch}. This is not the main checkout.`
        : `Linked worktree "${name}", on a detached HEAD. This is not the main checkout.`,
      claims: [name, ...(f.branch ? [f.branch] : [])],
    };
    return fact;
  }

  if (!f.branch) return null;
  const offDefault = !!f.defaultBranch && f.branch !== f.defaultBranch;
  const fact: ShelfFact = {
    label: cap(f.branch),
    icon: 'branch',
    note: offDefault
      ? `The main checkout is on ${f.branch}, not ${f.defaultBranch}. This is not a worktree — the branch was left here.`
      : `The main checkout, on ${f.branch}.`,
    claims: [f.branch],
  };
  if (offDefault) fact.marker = true;
  return fact;
}

/**
 * Does an agent tag's label merely restate something a server fact already says?
 *
 * The labels this catches are the ones the briefing used to ASK for — `wt: eur-multicurrency`,
 * `branch: feat/eur-multicurrency` — pinned by an agent because the server's tag was stale and
 * it had been told to say so itself. The server now follows every move
 * (src/lib/session-transcript-cwd.ts), so those pins are pure duplication, and the owner's
 * screenshot of three chips stating one branch twice is what they cost.
 *
 * Suppression is NOT a silent drop of information: it fires only when the agent's label carries
 * nothing the chip beside it is not already showing, so the fact stays on screen — once. A
 * label with anything else in it (`branch: feat/x (rebasing)`) is left alone.
 */
export function restates(label: string, claims: Set<string>): boolean {
  const bare = label.trim().replace(/^(wt|worktree|branch|checkout)\s*[:=]\s*/i, '').trim();
  return bare.length > 0 && claims.has(bare.toLowerCase());
}

// ---------------------------------------------------------------------------------------
// Layout — the ceiling, the demotion order, the count cap
// ---------------------------------------------------------------------------------------

/** The label a demoted row wears on the tag line — its lede, or its first fact. */
function demotedLabel(e: ShelfEntry): string {
  return e.lede ?? e.facts[0]?.label ?? e.id;
}

function factTag(entryId: string, fact: ShelfFact, index: number): ShelfTag {
  const tag: ShelfTag = { id: `${entryId}#${index}`, label: fact.label, dismissable: true };
  if (fact.url) tag.url = fact.url;
  if (fact.marker) tag.marker = true;
  if (fact.icon) tag.icon = fact.icon;
  return tag;
}

/** The id prefix of a SERVER-derived tag (the checkout chip). It OPENS with `#`, which a pin id
 *  cannot hold (`validatePin`), so no agent tag (`<entryId>#<n>`) can ever start with it. */
const SERVER_TAG_PREFIX = '#server#';

/**
 * The tag line split in two: the server's checkout chip, which the composer draws in its own
 * bottom row right after the `+` (owner 2026-11-07, "put main next to the +"), and everything
 * the agent pinned, which stays on the shelf. Order is kept within each half.
 */
export function splitCheckoutTags(tags: ShelfTag[]): { checkout: ShelfTag[]; rest: ShelfTag[] } {
  const checkout: ShelfTag[] = [];
  const rest: ShelfTag[] = [];
  for (const t of tags) (t.id.startsWith(SERVER_TAG_PREFIX) ? checkout : rest).push(t);
  return { checkout, rest };
}

/**
 * Everything the shelf shows this frame.
 *
 * `facts` are the SERVER-derived session facts (branch, worktree marker) — they lead the tag
 * line and are never dismissable. Agent tags follow in entry order (oldest first, so a new
 * pin appends rather than reshuffling the line under the user's cursor), then the demoted
 * rows.
 *
 * The row slot goes to the newest row-weight pin.
 * Everything else that wanted a row demotes, OLDEST FIRST — "it demoted, it did not close".
 */
export function layoutShelf(entries: ShelfEntry[], facts: ShelfFact[]): ShelfLayout {
  const notices: string[] = [];
  const byAge = [...entries].sort((a, b) => a.updatedAt - b.updatedAt);

  const wantRow = byAge.filter((e) => effectiveWeight(e) === 'row');
  const row = wantRow.length > 0 ? wantRow[wantRow.length - 1] : null;

  const demoted = wantRow.filter((e) => e !== row); // already oldest-first
  const demotedIds = demoted.map((e) => e.id);

  const serverTags: ShelfTag[] = facts.map((f, i) => {
    const tag: ShelfTag = { id: `${SERVER_TAG_PREFIX}${i}`, label: f.label, dismissable: false };
    if (f.url) tag.url = f.url;
    if (f.marker) tag.marker = true;
    if (f.warn) tag.warn = true;
    if (f.icon) tag.icon = f.icon;
    if (f.note) tag.note = f.note;
    return tag;
  });

  // Everything the server facts already state, casefolded once for the whole pass.
  const claimed = new Set(
    facts.flatMap((f) => f.claims ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean),
  );

  const agentTags: ShelfTag[] = byAge
    .filter((e) => effectiveWeight(e) === 'tag' && e.kind === 'pin')
    .flatMap((e) => (e.kind === 'pin' ? e.facts.map((f, i) => factTag(e.id, f, i)) : []))
    // A tag that says only what the checkout chip beside it says is not shown twice. See
    // `restates` for why this is a dedup rather than a silent cap.
    .filter((t) => !(claimed.size > 0 && !t.url && restates(t.label, claimed)));

  const demotedTags: ShelfTag[] = demoted.map((e) => ({
    id: e.id, label: demotedLabel(e), demoted: true, dismissable: true,
  }));

  // Every tag, in one list. No count cap and no width fold: the renderer wraps. The only
  // bound on how many tags a conversation can accumulate is `MAX_PINS_PER_CONVERSATION`
  // eviction in `foldViews`, which is loud and stays.
  const tags = [...serverTags, ...agentTags, ...demotedTags];

  return { row, tags, demotedIds, notices };
}

// ---------------------------------------------------------------------------------------
// Folding a message's views into the shelf
// ---------------------------------------------------------------------------------------

/** The port of a fact that links to a page on this Mac, or null. */
function loopbackPort(url: string | undefined): number | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) && u.port ? Number(u.port) : null;
  } catch { return null; }
}

/** Is an address on this Mac pinned here (a dev server)? */
export function pinsServer(entries: readonly ShelfEntry[]): boolean {
  return entries.some((e) => e.facts.some((f) => loopbackPort(f.url) !== null));
}

/**
 * Drop the addresses of servers the app closed (`closed`, from the session facts). Only what was
 * pinned BEFORE the closing goes: a server started again on the same port is pinned again, later.
 * A pin left with nothing to say goes with its address. Returns `prev` itself when nothing changed.
 */
export function dropClosedServers(prev: ShelfEntry[], closed: ReadonlyArray<{ port: number; at: number }>): ShelfEntry[] {
  let changed = false;
  const next = prev.flatMap((e) => {
    const facts = e.facts.filter((f) => {
      const port = loopbackPort(f.url);
      return port === null || !closed.some((c) => c.port === port && c.at > e.updatedAt);
    });
    if (facts.length === e.facts.length) return [e];
    changed = true;
    return facts.length || e.lede || e.detail ? [{ ...e, facts }] : [];
  });
  return changed ? next : prev;
}

function entryFromView(view: ChatViewSpec, at: number): ShelfEntry | null {
  if (view.type !== 'pin') return null;

  const entry: ShelfEntry = {
    kind: 'pin',
    id: view.id,
    weight: view.weight,
    facts: view.facts.map((f) => {
      const fact: ShelfFact = { label: f.label };
      if (f.url) { fact.url = f.url; fact.icon = 'link'; }
      if (f.marker) fact.marker = true;
      return fact;
    }),
    updatedAt: at,
  };

  if (view.lede) entry.lede = view.lede;
  else if (view.detail) {
    // The author wrote prose and no lede, so the SHELF makes one — and says it did. This is
    // the only place `ledeClamped` is ever set; `validatePin` strips whatever the agent sent.
    const { lede, clamped } = clampLede(view.detail);
    if (lede) { entry.lede = lede; if (clamped) entry.ledeClamped = true; }
  }
  if (view.detail) entry.detail = view.detail;
  return entry;
}

/**
 * Fold one message's views into the shelf's entries.
 *
 * ID-KEYED: re-sending an `id` UPDATES that entry in place and never appends a second — the
 * contract `checklist` already established, and the reason the agent can keep a pin current
 * instead of stacking a new card every turn. An updated entry keeps its POSITION in the list
 * (so the tag line doesn't reshuffle under the cursor) but takes the new `updatedAt`, which
 * is what lets it win the row slot.
 *
 * A pin carrying `drop` is the other half of that contract: it REMOVES `id`. Update alone was
 * not enough, because a shelf fact has no expiry — the agent could correct "the port is 5173"
 * forever but could never say "there is no server any more", and the stale chip stood until
 * the user pressed `×`. Retired ids are RETURNED rather than swallowed, so the caller can
 * close a panel that was open on one (`useShelf`), exactly as a user dismissal does.
 *
 * Past `MAX_PINS_PER_CONVERSATION` the oldest entries are evicted and COUNTED — the caller
 * reports the number, so a conversation that pinned 200 things says so instead of quietly
 * forgetting 176 of them.
 */
export function foldViews(
  prev: ShelfEntry[],
  views: ChatViewSpec[],
  at: number,
): { entries: ShelfEntry[]; evicted: number; retired: string[] } {
  // A Map rather than an array plus an index map: `set` on a key it already holds keeps that
  // key's POSITION (which is the update-in-place rule, unchanged) and `delete` removes one
  // without invalidating every index after it (which is what a drop needs). Insertion order
  // IS the list order, so a dropped-then-re-sent id correctly comes back as the newest.
  const byId = new Map(prev.map((e) => [e.id, e]));
  const retired: string[] = [];

  for (const view of views) {
    if (view.type === 'pin' && view.drop) {
      if (byId.delete(view.id)) retired.push(view.id);
      // An id the shelf isn't holding is a NO-OP, and deliberately a silent one: the user may
      // have dismissed that pin already, or the cap may have evicted it, and neither is a
      // state the agent can observe. A notice here would report the agent's ignorance to the
      // very person who caused it.
      continue;
    }
    const next = entryFromView(view, at);
    if (!next) continue;
    byId.set(next.id, next);
  }

  const entries = [...byId.values()];
  if (entries.length <= MAX_PINS_PER_CONVERSATION) return { entries, evicted: 0, retired };
  const evicted = entries.length - MAX_PINS_PER_CONVERSATION;
  return { entries: entries.slice(evicted), evicted, retired };
}
