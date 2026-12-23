import { useI18n } from '../../context/I18nContext';
import { channelDisplay, dayLabel, postChannel, type ChannelSummary, type FeedPost } from './threadsModel';

/** What he answered from the card. */
export type YesWord = 'yes' | 'no';

/**
 * The phone's "Needs your yes" card above the feed (telefon A + C's card, owner 7 Dec): the post
 * that waits on him, with Yes, No and Open. Yes and No are a REPLY under that post (the window
 * sends the words "Yes" or "No" the way his typed reply goes), never a separate approval action.
 * Open opens the thread. The buttons are the phone strip's own chips (`pg-filter-chip`).
 *
 * The card draws, the window decides: what was sent, the send in flight and its error live in
 * `ThreadsInstance`, so leaving the feed (a thread, a channel) never forgets an answer and a card
 * drawn again for an answered post never asks again. After an answer it says what went ("Yes
 * sent") with Open and OK; OK sits where Open was, never under the finger that pressed Yes, and
 * only OK brings the next waiting post. It says whose question it is and from which day, so an
 * older one is never taken for the one he just answered.
 */
export function NeedsYesCard({ post, channels, sent, pending, error, onAnswer, onOpen, onDone }: {
  post: FeedPost;
  channels: readonly ChannelSummary[];
  /** This post was answered from the card. */
  sent: YesWord | null;
  /** An answer is on its way. */
  pending: boolean;
  error: string | null;
  onAnswer(word: YesWord): void;
  onOpen(): void;
  /** OK after an answer: the next waiting post may show. */
  onDone(): void;
}) {
  const { t, locale } = useI18n();
  const channel = postChannel(post, channels);
  return (
    <section className={`th-yes${sent ? ' is-sent' : ''}`} data-testid="threads-needs-yes" data-sent={sent ?? undefined} aria-label={t('threads.kind.needs-yes')}>
      <small className="th-yes-k" role="status">
        {sent ? t(sent === 'yes' ? 'threads.yes.sentYes' : 'threads.yes.sentNo') : t('threads.kind.needs-yes')}
        {channel && <> · #{channelDisplay(channel.name)}</>}
      </small>
      <small className="th-yes-who" data-testid="threads-yes-who">{post.author.name} · {dayLabel(post.at, new Date(), t, locale)}</small>
      <b className="th-yes-t">{post.title}</b>
      <div className="th-yes-row">
        {sent ? (
          <>
            <button type="button" className="pg-filter-chip" onClick={onOpen} data-testid="threads-yes-open">
              <span className="pg-filter-chip-l">{t('threads.yes.open')}</span>
            </button>
            <button type="button" className="pg-filter-chip pg-filter-chip--on" onClick={onDone} data-testid="threads-yes-ok">
              <span className="pg-filter-chip-l">{t('threads.yes.ok')}</span>
            </button>
          </>
        ) : (
          <>
            <button type="button" className="pg-filter-chip pg-filter-chip--on" disabled={pending}
              onClick={() => onAnswer('yes')} data-testid="threads-yes-yes">
              <span className="pg-filter-chip-l">{t('threads.yes.yes')}</span>
            </button>
            <button type="button" className="pg-filter-chip" disabled={pending}
              onClick={() => onAnswer('no')} data-testid="threads-yes-no">
              <span className="pg-filter-chip-l">{t('threads.yes.no')}</span>
            </button>
            <button type="button" className="pg-filter-chip" disabled={pending} onClick={onOpen} data-testid="threads-yes-open">
              <span className="pg-filter-chip-l">{t('threads.yes.open')}</span>
            </button>
          </>
        )}
      </div>
      {error && <p className="th-yes-err" role="alert" data-testid="threads-yes-error">{error}</p>}
    </section>
  );
}
