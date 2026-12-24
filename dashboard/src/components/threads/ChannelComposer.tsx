import { useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useThreadMentions } from './MentionPicker';
import { ThreadSendBox } from './ThreadSendBox';
import { useChannelTargets } from '../../hooks/useThreads';

/**
 * The channel's own message box under the feed, Slack's "Message #channel" (owner-approved 7 Dec):
 * the thread panel's box itself (`ThreadSendBox`), so the same `@` picker and Send ▾. His message
 * lands in this channel (All: in All) as his own post; each `@` gets it as a job (or FYI), and the
 * answers come under it. With no `@` it stays here and goes to no one.
 */
export function ChannelComposer({ channel, short = false, project = null, onSent }: {
  channel: { id: string; name: string } | null;
  /** The phone: the box is one row until typed in, so the hint is the short one. */
  short?: boolean;
  /** The project its voice notes are recorded under (the one on screen). */
  project?: string | null;
  /** His message landed in the channel: its ref. */
  onSent?: (ref: string) => void;
}) {
  const { t } = useI18n();
  const targetsQ = useChannelTargets();
  const [recentKey, setRecentKey] = useState(0);
  const mentions = useThreadMentions(targetsQ.data?.targets, {}, recentKey);
  const where = channel ? `#${channel.name}` : t('threads.all');
  return (
    <ThreadSendBox place={{ channel: channel?.id ?? null }} scratchId={`threads-channel:${channel?.id ?? 'all'}`} title={where}
      mentions={mentions} loaded={targetsQ.isSuccess} who={t('threads.channel.who')}
      placeholder={t(short ? 'threads.channel.placeholderShort' : 'threads.channel.placeholder').replace('{where}', where)}
      onRecent={() => setRecentKey((k) => k + 1)} onSent={onSent} project={project} testId="threads-channel-composer" />
  );
}
