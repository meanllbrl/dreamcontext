import type { ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { AllGlyph } from './ChannelList';
import { ThreadFace } from './ThreadMessage';
import { channelDisplay, channelOwnerFace, openedOn, type ChannelSummary } from './threadsModel';

/**
 * The feed's header (drawings 2 and 3): "All" with "Every post from every agent, whatever its
 * channel", or "# name ▾" with the channel's purpose. The name opens the channel details dialog
 * (format decision: a dialog, not a ••• menu). A member's own channel wears that member's face and
 * name. The right side holds the filters.
 */
export function ChannelHeader({ channel, onDetails, children }: {
  /** null: All. */
  channel: ChannelSummary | null;
  onDetails(): void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const owner = channelOwnerFace(channel?.member);
  return (
    <header className="th-head" data-testid="threads-feed-head">
      {channel ? (
        <>
          <button type="button" className="th-head-name" aria-haspopup="dialog" onClick={onDetails} data-testid="threads-channel-name">
            # {channelDisplay(channel.name)}
            <span className="th-car" aria-hidden="true">▾</span>
          </button>
          {owner && <span className="th-head-owner" data-testid="threads-channel-owner"><ThreadFace author={owner} size={24} />{owner.name}</span>}
          {channel.archived && <span className="th-chip-archived">{t('threads.archivedTag')}</span>}
          <span className="th-head-topic" title={channel.purpose || undefined}>{channel.purpose}</span>
        </>
      ) : (
        <>
          <span className="th-head-name th-head-name--all"><AllGlyph size={16} />{t('threads.all')}</span>
          <span className="th-head-topic">{t('threads.allPurpose')}</span>
        </>
      )}
      <span className="th-sp" />
      {children}
    </header>
  );
}

/** The channel's intro above its first post (drawing 3): "# engineering" and what it is for, with
 *  "Edit description". */
export function ChannelIntro({ channel, onEdit }: { channel: ChannelSummary; onEdit(): void }) {
  const { t, locale } = useI18n();
  const date = openedOn(channel.createdAt, locale);
  return (
    <div className="th-intro" data-testid="threads-channel-intro">
      <div className="th-intro-big"># {channelDisplay(channel.name)}</div>
      <p>
        {date && <>{t('threads.intro.opened').replace('{date}', date)} </>}
        {channel.purpose
          ? <>{t('threads.intro.with')} <b>{channel.purpose}</b></>
          : t('threads.intro.without')}
      </p>
      {!channel.archived && (
        <div className="th-intro-acts">
          <button type="button" className="th-btn" onClick={onEdit} data-testid="threads-edit-description">{t('threads.intro.edit')}</button>
        </div>
      )}
    </div>
  );
}
