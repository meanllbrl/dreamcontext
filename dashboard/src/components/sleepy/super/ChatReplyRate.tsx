import { useScorecard } from '../../../hooks/useScorecard';
import { RateDialog } from './ScorecardCard';
import { useAgents } from '../../../hooks/useAgents';
import { IconButton } from '../chat/atoms';

/**
 * Whose reply this is, when it can be rated: the chat's agent, only when it is an AI Team member
 * of this project (on its roster, `GET /api/agents`). Any other agent a chat speaks as (one that
 * left the team, a sub-agent type, another project's) has no Scorecard, and its Rate would only
 * fail; the main Super (a mirror) speaks as no agent. No roster yet: no button, never a guess.
 */
export function ratableMember(
  session: { agent?: string | null; superMirror?: boolean } | null | undefined,
  roster: ReadonlyArray<{ slug: string }> | null | undefined,
): string | null {
  const agent = session && !session.superMirror ? session.agent : null;
  if (!agent || !roster) return null;
  return roster.some((a) => a.slug === agent) ? agent : null;
}

/** The reply's Rate button: drawn only when its chat's agent is on this project's AI Team. */
export function RateReplyButton({ session, onRate }: { session: { agent?: string | null; superMirror?: boolean }; onRate: () => void }) {
  const roster = useAgents();
  if (!ratableMember(session, roster.data)) return null;
  return <IconButton label="Rate this reply" onClick={onRate}>☆</IconButton>;
}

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
