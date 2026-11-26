import {
  HAND_BACK_REPLY_MAX, handoffContinuePrompt, isHandBackReply, jobHandoffRecord, readHandoffRecord, rotationDecision,
  stampHandoffRecord, superFallbackRecord, writeHandoffRecord,
  type HandoffRecord, type RotationDecision,
} from '../../lib/context-watch.js';
import { superChildContext, type SuperChildContext } from '../../lib/super/handoff-task.js';
import { startHandoffRun, type HandoffRun, type HandoffStage } from '../../lib/handoff-progress.js';
import { ROTATE_HOLD_MAX_MS, startRotating, takeFreshDelivered } from '../../lib/super/fresh-session.js';
import { superHandoffTask } from '../../lib/super/handoff-file.js';
import { withResumeDigest } from '../../lib/super/resume-digest.js';
import { superOfSession } from '../../lib/super/store.js';
import { superKnownLanguage } from '../../lib/super/inbox.js';
import { withOwnerLanguage } from '../../lib/super/owner-language.js';
import { userTextsSinceSync, withCarriedTexts } from '../../lib/super/send-rotation.js';
import { liveTranscriptPath } from '../../lib/transcript-locate.js';

/**
 * The context handoff's rotation at a pane's main `result` frame, out of agent-chat.ts so every
 * case is tested against the real record files (task super-agent-devrini-…). ONE decision per
 * frame (`rotationDecision`): the pane's own record, or — in the Super Agent's pane, after its
 * "New session" turn — a fallback record the server writes when the super wrote none. Never two.
 *
 * `/clear` sent as a stream-json USER frame rotates the conversation in-process and fires
 * SessionStart with `source=clear`, so the pane's websocket, pin id and tab env all survive.
 * `actedAt` is the idempotency latch and this is its ONLY writer (the SessionStart hook owns
 * `consumedAt`): without it every later result would clear again.
 */
export interface RotationInput {
  contextRoot: string;
  /** The pane's pin id (the record key); null = a pane with no pin never rotates. */
  pane: string | null;
  /** The Super Agent's pane: its fresh latch counts, and a rotation holds its inbox. */
  isSuper: boolean;
  frame: Record<string, unknown>;
  /** A refusal read earlier in this turn, or on this very frame. */
  isLimit: boolean;
  observedConversation: string;
  lastMainContext: number;
  /** Open one turn and write one user frame (the bridge's `openTurn` + `writeStdin`). */
  writeUserTurn: (text: string) => void;
  startRun: (run: HandoffRun) => void;
  now?: Date;
  /** When the acting turn began (the pane's own stamp at 0 -> 1 turns). A task record written in
   *  this turn carries the texts folded into it after the record's `at` (D3); 0 = carry nothing. */
  turnStartedAt?: number;
  /** The old conversation's transcript, for that carry; absent = found by its id. Tests inject it. */
  transcriptPath?: string | null;
  /** The pane's Super child job; absent = looked up in the super records. Tests inject it. */
  childOf?: SuperChildContext | null;
}

/** A carried text without the `[dreamcontext]` hand-off-first lead the send route put ahead of it. */
function dropLead(text: string): string {
  return text.replace(/^\[dreamcontext\] This session is at [^\n]*\n*/, '').trim();
}

export function handleRotationAtResult(input: RotationInput): RotationDecision {
  const { contextRoot, pane } = input;
  if (!pane) return 'none';
  // Taken (and so cleared) on every main result: a latch never outlives the turn it was set in.
  const latch = input.isSuper ? takeFreshDelivered(pane) : null;
  let record: HandoffRecord | null = readHandoffRecord(contextRoot, pane);
  // A Super child's reply opening `HANDOFF:` (the send lead's and the hard-band nudge's ask) is its
  // handoff: no `tasks handoff` ran, so the server writes the record. Only a live child of a super
  // of this vault, looked up only when the reply carries the mark.
  const reply = typeof input.frame.result === 'string' ? input.frame.result : '';
  let child: SuperChildContext | null = null;
  // Never while this pane's last rotation is still opening (acted, its fresh session not started
  // yet, within the hold): the `/clear` and continue turns' own results must not rotate again.
  const actedMs = record?.actedAt && !record.consumedAt ? Date.parse(record.actedAt) : NaN;
  const rotating = Number.isFinite(actedMs) && (input.now ?? new Date()).getTime() - actedMs < ROTATE_HOLD_MAX_MS;
  if (!input.isSuper && !rotating && isHandBackReply(reply)) {
    child = input.childOf !== undefined ? input.childOf : superChildContext(contextRoot, [pane, input.observedConversation]);
  }
  const decision = rotationDecision({ record, latch: !!latch, isError: input.frame.is_error === true, isLimit: input.isLimit, handBack: !!child });
  if (decision === 'none') return decision;
  if (decision === 'handback') {
    record = jobHandoffRecord(pane, input.observedConversation, input.lastMainContext > 0 ? input.lastMainContext : null, child as SuperChildContext, input.now);
    if (!writeHandoffRecord(contextRoot, pane, record)) throw new Error('could not write the hand-back handoff record');
  }
  if (decision === 'fallback') {
    record = superFallbackRecord(pane, input.observedConversation, input.lastMainContext > 0 ? input.lastMainContext : null, input.now);
    // A member's Super pane rotates onto ITS own handoff file (plan-r10 1), never main's.
    const own = superOfSession(pane);
    if (own && own.superId !== 'main') record = { ...record, task: superHandoffTask(own.superId) };
    if (!writeHandoffRecord(contextRoot, pane, record)) throw new Error('could not write the fallback handoff record');
  }
  const rec = record as HandoffRecord;
  stampHandoffRecord(contextRoot, pane, { actedAt: (input.now ?? new Date()).toISOString() });
  // Both are USER frames, so both open turns (see turnsInFlight's header in agent-chat.ts).
  input.writeUserTurn('/clear');
  // A fresh Super session has no message of his to copy the language from: the turn names it.
  // The digest (START tree, changed paths, open review, next command) saves the successor the
  // rediscovery that cost a median 28 tool calls before its first edit (audit OR-9).
  let prompt = withResumeDigest(handoffContinuePrompt(rec, { fallback: decision === 'fallback' }), rec, contextRoot, pane);
  // D3 carry: a message folded into the acting turn after `tasks handoff` wrote this record was
  // seen by the old session only after its entry; the fresh one gets it, once, under one heading.
  // A record from an earlier turn carries nothing (every mid-turn frame of this turn was held).
  if (decision === 'record' && rec.kind !== 'super' && input.turnStartedAt) {
    const at = Date.parse(rec.at);
    if (Number.isFinite(at) && at >= input.turnStartedAt) {
      try {
        const path = input.transcriptPath !== undefined ? input.transcriptPath : liveTranscriptPath(null, input.observedConversation);
        prompt = withCarriedTexts(prompt, userTextsSinceSync(path, at));
      } catch { /* an unreadable transcript rotates as today */ }
    }
  }
  // A hand-back: the reply IS the state, and the message that asked for it (the Super's send, which
  // opened this turn, and anything folded in after) rides along whole, whatever the reply kept.
  if (decision === 'handback') {
    const kept = reply.length > HAND_BACK_REPLY_MAX ? `${reply.slice(0, HAND_BACK_REPLY_MAX)}\n[…cut]` : reply;
    prompt = `${prompt}\n\nThe previous session's hand-back reply:\n---\n${kept.trim()}\n---`;
    if (input.turnStartedAt) {
      try {
        const path = input.transcriptPath !== undefined ? input.transcriptPath : liveTranscriptPath(null, input.observedConversation);
        prompt = withCarriedTexts(prompt, userTextsSinceSync(path, input.turnStartedAt).map(dropLead).filter(Boolean));
      } catch { /* the reply alone carries the state */ }
    }
  }
  input.writeUserTurn(input.isSuper ? withOwnerLanguage(prompt, superKnownLanguage(pane)) : prompt);
  input.startRun(startHandoffRun({
    task: rec.task,
    title: rec.title,
    contextTokens: rec.contextTokens ?? input.lastMainContext,
    fromSession: input.observedConversation,
    ...(rec.kind === 'super' ? { kind: 'super' as const } : {}),
  }));
  if (input.isSuper) startRotating(pane);
  return decision;
}

/**
 * Has the rotated super pane finished its fresh session's first turn? Read on a main `result`
 * with the run's stage and the open-turn count from BEFORE this frame. The `/clear` turn's own
 * result never counts: it comes while the run is still `clearing`, or with the continue turn
 * still open (2 in flight) — unless the fresh session has already answered (`done`).
 */
export function rotationFinished(stageBefore: HandoffStage | undefined, turnsBefore: number): boolean {
  if (!stageBefore || stageBefore === 'clearing') return false;
  return turnsBefore <= 1 || stageBefore === 'done';
}
