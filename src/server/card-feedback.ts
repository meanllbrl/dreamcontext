/**
 * A card the chat did not draw, told to the AGENT that wrote it.
 *
 * The chat validates every `dream-view` card before it draws it (chat-view-spec.ts) and shows the
 * owner a one-line note for a card it skipped: a run card whose command spans two lines, a fifth
 * card in one answer, a secret card with no key. Until this module the agent never heard that.
 * It went on believing its card was on screen and said so ("I dropped the terminal card above,
 * click ▶", Antigravity, owner 2026-11-03), and Codex wrote the same two-line run card. A refusal
 * the agent cannot see is a claim it keeps making (checkout-directive.ts says the same of a refused
 * checkout).
 *
 * So the server reads the turn's answer with the SAME rules at the turn's end and, when a card was
 * skipped, writes one hidden turn to the agent naming what was skipped and why, so it can send the
 * card again correctly and correct what it told the owner. The rules are never relaxed: a run card
 * still shows in full what it runs, on one line.
 *
 * Hidden: the text starts with `<`, which the transcript history and the past-chats index read as
 * the harness's, never the owner's (transcript-history.ts `userPromptOf`). At most once per owner
 * turn: the answer to a feedback turn is never fed back again, so a model that repeats its mistake
 * costs one extra turn, never a loop.
 */
import { CARD_FEEDBACK_TAG, MAX_VIEWS_PER_MESSAGE, isCardFeedbackText, parseViewBlock } from '../lib/chat-view-spec.js';
import { ownerTextFeedback } from '../lib/super/owner-text-gate.js';
import { undeliveredNote } from '../lib/super/undelivered.js';
import { markedOnly, splitReplySections } from '../lib/telegram/format.js';
import type { OwnerLanguage } from '../lib/super/owner-language.js';

export { CARD_FEEDBACK_TAG };

/** The chat's own `dream-view` fence (chatActions.ts BLOCK_FENCE_RE, the view half): indented or
 *  not, backticks or tildes, closed by the same fence. An unclosed fence is not a card yet. */
const VIEW_FENCE_RE = /^([ \t]*)(```|~~~)[ \t]*dream-view[ \t]*\r?\n([\s\S]*?)\r?\n?\1\2[ \t]*$/gim;


/** What the chat skipped in one answer, as the owner was told it; empty = every card was drawn. */
export function skippedCards(answer: string): string[] {
  const notices: string[] = [];
  let count = 0;
  let overCap = false;
  for (const m of answer.replace(/\u0000/g, '').matchAll(VIEW_FENCE_RE)) {
    count += 1;
    if (count > MAX_VIEWS_PER_MESSAGE) { overCap = true; continue; }
    notices.push(...parseViewBlock(m[3] ?? '').notices);
  }
  if (overCap) notices.push(`An answer asked for more than ${MAX_VIEWS_PER_MESSAGE} cards: the ones after the ${MAX_VIEWS_PER_MESSAGE}th were not drawn. Send the rest in your next answer.`);
  return notices;
}

/** The hidden turn for one answer, or null when nothing was skipped. */
export function cardFeedback(answer: string): string | null {
  const skipped = skippedCards(answer);
  if (!skipped.length) return null;
  return [
    `<${CARD_FEEDBACK_TAG}>`,
    'The chat did NOT draw part of your last answer. The owner sees only this note where the card should be:',
    ...skipped.map((n) => `- ${n}`),
    'If you told the owner a card is there, say plainly that it was not drawn, then send it again by the rules: a run card\'s "command" is ONE line (join steps with && or ;, or write a script and run that), and one answer holds at most ' + `${MAX_VIEWS_PER_MESSAGE} cards. Do not mention this note itself.`,
    `</${CARD_FEEDBACK_TAG}>`,
  ].join('\n');
}

/**
 * One hidden turn from its parts: the skipped-card note as it is when it stands alone, else every
 * part inside ONE card-feedback tag, so the bridge and the history read it as the harness's
 * (`isCardFeedbackText`) whatever it carries.
 */
export function feedbackTurn(parts: readonly (string | null | undefined)[]): string | null {
  const have = parts.filter((p): p is string => !!p && !!p.trim());
  if (!have.length) return null;
  if (have.length === 1 && isCardFeedbackText(have[0])) return have[0];
  const inner = have.map((p) => p.replace(new RegExp(`^\\s*<${CARD_FEEDBACK_TAG}>\\n?|\\n?</${CARD_FEEDBACK_TAG}>\\s*$`, 'g'), ''));
  return [`<${CARD_FEEDBACK_TAG}>`, ...inner, `</${CARD_FEEDBACK_TAG}>`].join('\n');
}

/**
 * What a Super chat adds to its turn's end: a text the phone held for not being in his language
 * (owner-text-gate.ts) comes back to the Super as a request to write it again, and what did not
 * reach him (undelivered.ts) is told. Read at the `result`, never before.
 */
export interface SuperTurnGate {
  /** His language as the server knows it (owner-language.ts), or null. */
  lang(): OwnerLanguage | null;
  /** A text written for him (inbox.ts `isOwnerProse`), passed in so this module stays light. */
  isOwnerProse(text: string): boolean;
  /** What of its answers did not reach him (undelivered.ts), taken. */
  undelivered(): string[];
  /** The running turn is folded right now (inbox.ts `superTurnQuiet`), read as each text comes. */
  quiet?(): boolean;
  /** The running turn is a recap (inbox.ts `superTurnMark`): only its `re:` sections reach the
   *  phone (hub.ts), so only those are judged. */
  recap?(): boolean;
}

/** What the chat route knows at a main `result`, for `endedClean`. */
export interface TurnEnd {
  readonly subtype: unknown;
  readonly isError: boolean;
  /** The result frame's `terminal_reason`: Stop ends a Claude turn as `success` + `aborted_*`. */
  readonly terminalReason: unknown;
  /** The owner pressed Stop since the last main result. */
  readonly stopAsked: boolean;
  /** The API refused this turn (a limit), or a refusal was seen earlier in it. */
  readonly limited: boolean;
  /** A handoff is rotating this pane, or a respawn is queued. */
  readonly rotating: boolean;
  readonly respawning: boolean;
  readonly turnsInFlight: number;
  /** An account switch is pending: the next child owns the next turn. */
  readonly switchPending: boolean;
  /** Owner messages held for the switch or the resend. */
  readonly heldTexts: number;
  /** The child's stdin is closing (linger, handed off). */
  readonly stdinEnding: boolean;
}

/** Did the turn end so that a hidden turn may follow it? Anything else writing next, or a turn the
 *  owner cut short, means no: the hidden turn would race the other writer or answer a Stop. */
export function endedClean(t: TurnEnd): boolean {
  const stopped = t.stopAsked || (typeof t.terminalReason === 'string' && t.terminalReason.startsWith('aborted'));
  return t.subtype === 'success' && !t.isError && !stopped && !t.limited && !t.rotating && !t.respawning
    && t.turnsInFlight === 0 && !t.switchPending && t.heldTexts === 0 && !t.stdinEnding;
}

/**
 * One chat's bookkeeping: the main agent's words this turn, and whether the turn now ending was a
 * feedback turn. Fed every frame of the child's stdout; asked once at each main `result`.
 */
export class CardFeedbackTracker {
  private words: string[] = [];
  /** Per word: written while the turn was folded (its non-prose never reached the phone). */
  private quiet: boolean[] = [];
  /** Per word: written in a recap turn (only its marked sections ever reach the phone). */
  private recap: boolean[] = [];
  private answeringFeedback = false;

  /** `gate`: a Super chat's owner-text checks (none for any other chat). */
  constructor(private readonly gate: SuperTurnGate | null = null) {}

  /** A frame from the child: the main agent's text blocks are kept, a sub-agent's and the
   *  bridge's own notes (`<synthetic>`) are not. */
  noteFrame(obj: Record<string, unknown>): void {
    if (obj.type !== 'assistant' || obj.parent_tool_use_id) return;
    const message = obj.message as { model?: unknown; content?: unknown } | undefined;
    if (message?.model === '<synthetic>' || !Array.isArray(message?.content)) return;
    for (const b of message.content) {
      if (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string') {
        this.words.push((b as { text: string }).text);
        this.quiet.push(!!this.gate?.quiet?.());
        this.recap.push(!!this.gate?.recap?.());
      }
    }
  }

  /**
   * The main turn ended: the hidden turn to write now, or null. `ok` = the turn ended normally
   * (no error, no refusal, nothing else about to restart or rotate the session).
   * The answer to a feedback turn is never judged again (no loop), except for what did not reach
   * him: a re-send that fails is told, and a failure noted while that turn ran is told now, not
   * left for his next turn (undelivered.ts keeps each line from being told twice in a row).
   */
  atResult(ok: boolean): string | null {
    const texts = this.words;
    const quiet = this.quiet;
    const recap = this.recap;
    this.words = [];
    this.quiet = [];
    this.recap = [];
    const wasFeedback = this.answeringFeedback;
    this.answeringFeedback = false;
    if (!ok) return null;
    const lost = this.gate ? undeliveredNote(this.gate.undelivered()) : null;
    if (wasFeedback) {
      const text = feedbackTurn([lost]);
      if (text) this.answeringFeedback = true;
      return text;
    }
    // What of each text the phone could get: a recap's owed sections only (hub.ts), never its retelling.
    const facing = texts.map((t, i) => (recap[i] ? markedOnly(t) : t));
    const gate = this.gate ? ownerTextFeedback(facing, {
      lang: this.gate.lang(),
      isOwnerProse: (t) => this.gate!.isOwnerProse(t),
      sections: (t) => splitReplySections(t).map((s) => s.text),
      quiet,
    }) : null;
    const text = feedbackTurn([cardFeedback(texts.join('\n\n')), gate, lost]);
    if (text) this.answeringFeedback = true;
    return text;
  }

  /** A hidden turn written outside a turn's end (an idle Super told what did not reach him): the
   *  answer to it is never fed back either. */
  noteFeedbackWritten(): void {
    this.answeringFeedback = true;
  }
}
