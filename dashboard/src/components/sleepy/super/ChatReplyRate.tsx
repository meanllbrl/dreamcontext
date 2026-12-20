import { useEffect, useState } from 'react';
import { useScorecard } from '../../../hooks/useScorecard';
import { chatRatingKeyAt } from '../../../lib/scorecardModel';
import { RateDialog, RunStars } from './ScorecardCard';
import { useAgents } from '../../../hooks/useAgents';
import { IconButton } from '../chat/atoms';

/** The project's Super Agent as a scorecard subject (plan super-yildiz D1): its card's slug. */
export const SUPER_SUBJECT = 'super';

type RateSession = { agent?: string | null; superMirror?: boolean; mode?: string };

/**
 * Whose reply this is, when it can be rated (plan super-yildiz D3): an AI Team member of this
 * project (on its roster, `GET /api/agents`) in its own chat or its own Super, or the project's
 * own Super, which speaks as no agent (its chat, or the phone's mirror of it): `super`. Any other
 * agent a chat speaks as (one that left the team, a sub-agent type, another project's) has no
 * Scorecard, and its Rate would only fail. No roster yet: no member button, never a guess. The
 * server reads a Super reply only from the Super record's own session, never from this.
 */
export function ratableSubject(
  session: RateSession | null | undefined,
  roster: ReadonlyArray<{ slug: string }> | null | undefined,
): string | null {
  const subject = replySubject(session);
  if (subject === SUPER_SUBJECT) return subject;
  if (!subject || !roster) return null;
  return roster.some((a) => a.slug === subject) ? subject : null;
}

/** Who speaks in this chat, before the roster check: the agent, or `super` for the project's Super. */
export function replySubject(session: RateSession | null | undefined): string | null {
  if (!session) return null;
  const agent = session.agent || null;
  if (!agent) return session.mode === 'super' || session.superMirror ? SUPER_SUBJECT : null;
  return session.superMirror ? null : agent;
}

/** The reply's Rate button: drawn only when its chat's speaker has a Scorecard here. */
export function RateReplyButton({ session, onRate }: { session: RateSession; onRate: () => void }) {
  const roster = useAgents();
  if (!ratableSubject(session, roster.data)) return null;
  return <IconButton label="Rate this reply" onClick={onRate}>☆</IconButton>;
}

/**
 * Under a rated reply (drawing oy-super-yanit): its stars, "You rated N", his note and what was
 * learned, the same row a rated run draws (`RunStars`), keyed by the reply's transcript time. An
 * unrated reply draws nothing (its ☆ is in the hover bar or the long-press menu). Once found, the
 * key is kept, so a Clear keeps its Undo in place.
 */
export function ReplyStars({ session, ts, known }: { session: RateSession; ts: number; known?: string | null }) {
  const roster = useAgents();
  const subject = ratableSubject(session, roster.data);
  const q = useScorecard(subject);
  const [kept, setKept] = useState<string | null>(null);
  const found = q.data ? chatRatingKeyAt(q.data.card.ratings, q.data.prefix, ts, known) : null;
  useEffect(() => { if (found && found !== kept) setKept(found); }, [found, kept]);
  const sessionKey = found ?? kept;
  if (!subject || !sessionKey) return null;
  return <RunStars member={subject} sessionKey={sessionKey} reply />;
}

/** One readable line of a reply: markdown marks out, at most 80 characters. */
export function replyLine(text: string): string {
  const line = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]+/g, '').trim()).find(Boolean) ?? '';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * The Rate window opened from a reply (plan serbest-puan, super-yildiz D3): the Scorecard's own
 * window, as a sheet, with this reply chosen. The server finds the reply in the chat's transcript
 * by its text, so a key never names a reply that is not there.
 */
export function ChatReplyRate({ member, sessionId, text, onClose, onRated }: {
  member: string; sessionId: string; text: string; onClose: () => void;
  /** The stored key of this reply's rating (the server's answer): its row draws under it at once. */
  onRated?: (runKey: string) => void;
}) {
  const q = useScorecard(member);
  if (!q.data || !sessionId) return null;
  return (
    <RateDialog slug={member} name={nameOf(member)} data={q.data} placement="sheet" onClose={onClose} onRated={onRated}
      reply={{ sessionId, text: text.slice(0, 2_000), title: replyLine(text) }} />
  );
}

/** The member's name from its slug ("meta-ads" -> "Meta", "super" -> "Super"): the chat holds no title. */
function nameOf(slug: string): string {
  const head = slug.split('-')[0] || slug;
  return head.charAt(0).toUpperCase() + head.slice(1);
}
