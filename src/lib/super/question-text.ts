/**
 * The question words a list or banner shows (task bekleyen-sonra D11): the stored text minus the
 * ` (options: …)` segment the server appends to an escalated child question (`inbox.ts`
 * `escalationText`), which ends the question words (several lines when a card asks several questions), before any
 * `\nIts card says:` line.
 * Nothing else changes: agents keep reading the full `ownerText`, and the answer card keeps the
 * options where he picks one. MIRRORED by `dashboard/src/lib/questionText.ts` (pinned by
 * tests/unit/question-text.test.ts): change both or neither.
 */
export function shownQuestion(text: string | undefined | null): string {
  if (typeof text !== 'string' || !text) return '';
  // The segment ends the question words, which may span lines (a card asking several questions
  // joins them with a newline): it sits just before the card's own `\nIts card says:` line, or at
  // the very end when there is none.
  const card = text.indexOf('\nIts card says:');
  const head = card < 0 ? text : text.slice(0, card);
  const rest = card < 0 ? '' : text.slice(card);
  const at = head.lastIndexOf(' (options: ');
  if (at < 0 || !head.endsWith(')') || head.indexOf('\n', at) >= 0) return text;
  return head.slice(0, at) + rest;
}
