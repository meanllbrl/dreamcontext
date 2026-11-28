import { useScorecard } from '../../../hooks/useScorecard';
import { RateDialog } from './ScorecardCard';

/** One readable line of a reply: markdown marks out, at most 80 characters. */
export function replyLine(text: string): string {
  const line = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]+/g, '').trim()).find(Boolean) ?? '';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * The Rate window opened from a reply in an AI Team member's chat (plan serbest-puan): the
 * Scorecard's own window, as a sheet, with this reply chosen. The server finds the reply in the
 * chat's transcript by its text, so a key never names a reply that is not there.
 */
export function ChatReplyRate({ member, sessionId, text, onClose }: { member: string; sessionId: string; text: string; onClose: () => void }) {
  const q = useScorecard(member);
  if (!q.data || !sessionId) return null;
  return (
    <RateDialog slug={member} name={nameOf(member)} data={q.data} placement="sheet" onClose={onClose}
      reply={{ sessionId, text: text.slice(0, 2_000), title: replyLine(text) }} />
  );
}

/** The member's name from its slug ("meta-ads" -> "Meta"): the chat holds no title. */
function nameOf(slug: string): string {
  const head = slug.split('-')[0] || slug;
  return head.charAt(0).toUpperCase() + head.slice(1);
}
