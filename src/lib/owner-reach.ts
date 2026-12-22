/**
 * The one sentence that tells an agent how to reach the owner on purpose (owner 2026-12-17: a
 * personal agent's reminder or report has to reach him wherever he is). Shared by the chat surface
 * (every in-app chat: the Super, AI Team members) and a scheduled routine's prompt, so the two
 * never drift. The tool itself is `dreamcontext notify --owner` (cli/commands/notify.ts).
 */
export const OWNER_REACH_LINE =
  'Something the owner must see now while he is not in this chat (a reminder at its hour, a report, "you have not logged lunch"): `dreamcontext notify --owner "<title>" "<one or two lines>"` reaches his phone app, his Telegram and his Mac in one call and prints which it reached; never for an ordinary reply he is already reading.';
