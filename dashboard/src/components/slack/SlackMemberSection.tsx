import { useI18n } from '../../context/I18nContext';
import { isDesktop } from '../../lib/desktop';
import { useSlackStatus } from '../../api/slack';
import { SlackAgentBlock } from './SlackSettings';
import '../access/access.css';
import './slack.css';

/**
 * A member's "Slack" section (slack-izin-profili, drawing 2): its own switch and channels inside
 * the project's one Slack app. Not connected: one line pointing at Settings › Slack. The switch
 * needs the member's Telegram bot (D2); without it the section says so beside the switch.
 */
export function SlackMemberSection({ slug, name }: { slug: string; name: string }) {
  const { t } = useI18n();
  const status = useSlackStatus(slug);
  if (!isDesktop()) return null;
  const s = status.data;
  const ready = !!s?.app?.ownerUserId;
  return (
    <section className="agp-section" aria-label={t('slack.member.title')} data-section="slack" data-testid="slack-member">
      {!s ? (
        <>
          <h3 className="agp-h">{t('slack.member.title')}</h3>
          <p className={status.isError ? 'acc-error' : 'acc-hint'}>{status.isError ? t('slack.error.load') : t('slack.loading')}</p>
        </>
      ) : !ready ? (
        <>
          <h3 className="agp-h">{t('slack.member.title')}</h3>
          <p className="acc-hint" data-testid="slack-member-off">{t('slack.member.notConnected')}</p>
        </>
      ) : (
        <SlackAgentBlock
          status={s}
          target={slug}
          name={name}
          variant="section"
          footer={(
            <>
              <p className="acc-hint">{t('slack.member.people')}</p>
              <p className="acc-hint">{t('slack.member.needsBot').replace('{name}', name)}</p>
            </>
          )}
        />
      )}
    </section>
  );
}

/** The profile row's value: "Connected" when the member answers in at least one channel. */
export function useSlackMemberValue(slug: string): string {
  const { t } = useI18n();
  const status = useSlackStatus(slug);
  const a = status.data?.app?.agents[slug];
  if (!status.data) return '';
  return t(a?.on && a.channels.length ? 'memberProfile.connected' : 'memberProfile.notConnected');
}
