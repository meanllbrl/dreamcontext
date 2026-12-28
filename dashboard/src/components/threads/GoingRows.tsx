import type { ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import type { MentionRow } from './threadsModel';
import { ThreadPostMessage, type ThreadRowAuthor } from './ThreadMessage';
import { hhmm } from './threadsModel';
import type { GoingMessage } from './threadOutbox';

/**
 * His messages on their way, drawn as his own rows at the end of a thread, a conversation or a
 * channel from the moment he presses send (owner 2026-12-26). The server's copy takes the row's place
 * once the view holds it (`stillGoing`); one that did not go waits above the box with why and Try again.
 */
export function GoingRows({ rows, author, mentions, sub }: {
  rows: readonly GoingMessage[];
  author: ThreadRowAuthor;
  mentions?: readonly MentionRow[];
  /** A quiet line under the name (which post it answers). */
  sub?: (m: GoingMessage) => ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      {rows.map((m) => (
        <ThreadPostMessage key={m.id} testId="threads-going" itemId={m.id} author={author} at={hhmm(new Date(m.at).toISOString())}
          body={m.text} mentions={mentions} sub={sub?.(m)}>
          <p className="th-handed th-went is-queued" role="status" data-testid="threads-going-state">
            <span className="th-handed-dot" aria-hidden="true" />
            {t(m.landed ? 'threads.say.sent' : 'threads.say.sending')}
          </p>
        </ThreadPostMessage>
      ))}
    </>
  );
}
