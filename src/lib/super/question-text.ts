/**
 * The question words a list or banner shows (task bekleyen-sonra D11): the stored text minus the
 * ` (options: …)` segment the server appends to an escalated child question (`inbox.ts`
 * `escalationText`), which sits at the end of the first line, before any `\nIts card says:` line.
 * Nothing else changes: agents keep reading the full `ownerText`, and the answer card keeps the
 * options where he picks one. MIRRORED by `dashboard/src/lib/questionText.ts` (pinned by
 * tests/unit/question-text.test.ts): change both or neither.
 */
export function shownQuestion(text: string | undefined | null): string {
  if (typeof text !== 'string' || !text) return '';
  const nl = text.indexOf('\n');
  const first = nl < 0 ? text : text.slice(0, nl);
  const rest = nl < 0 ? '' : text.slice(nl);
  const at = first.lastIndexOf(' (options: ');
  if (at < 0 || !first.endsWith(')')) return text;
  return first.slice(0, at) + rest;
}
