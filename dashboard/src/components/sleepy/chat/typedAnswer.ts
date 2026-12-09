/**
 * His typed message while a question card waits IS that card's answer (owner 2026-12-09: "bazen
 * bana bir soru soruyor, ben yazılı cevap veriyorum ... bu normal chat'teki agent için de
 * geçerli"). Claude Code treats words typed under an AskUserQuestion the same way: the card closes
 * with them as its answer, never a stuck card plus a second message queued behind it.
 *
 * Pure: which card a message answers, and the picks it carries (`superAnswerPicks`, the one shape
 * every surface builds: free text with no pick IS the first question's answer).
 */
import { superAnswerPicks } from '../../../../../src/lib/super/request-answer.js';
import type { QuestionSpec } from '../../../lib/chatProtocol';
import { TG_SENTINEL_CHAR } from '../../../lib/chatProtocol';

interface PendingLike {
  kind: string;
  requestId: string;
  questions?: QuestionSpec[];
}

/** The card a typed message answers and the picks it carries, or null when it answers none: no
 *  question card waits, the text is empty, a slash command, or a Telegram turn (the hub answers
 *  those through its own `answer_pending`). The oldest waiting question is the one answered. */
export function typedAnswerFor(
  pending: readonly PendingLike[],
  text: string,
): { requestId: string; questions: QuestionSpec[]; picked: Record<string, string>; notes?: Record<string, string> } | null {
  const words = text.trim();
  if (!words || words.startsWith('/') || words.startsWith(TG_SENTINEL_CHAR)) return null;
  const card = pending.find((p) => p.kind === 'question' && Array.isArray(p.questions) && p.questions.length > 0);
  if (!card?.questions) return null;
  const picks = superAnswerPicks(card.questions.map((q) => ({ question: q.question, options: q.options ?? [], multiSelect: q.multiSelect })), [], words);
  if (!picks.ok) return null;
  // A card of several questions: his one message answers them all, so each carries it whole (the
  // agent reads his words under every question, never "no answer" for the rest).
  const picked = Object.fromEntries(card.questions.map((q) => [q.question, words]));
  return { requestId: card.requestId, questions: card.questions, picked: card.questions.length > 1 ? picked : picks.picked, ...(picks.notes ? { notes: picks.notes } : {}) };
}
