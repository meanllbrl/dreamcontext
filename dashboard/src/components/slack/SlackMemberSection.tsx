import { useEffect, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useApi } from '../../context/VaultContext';
import { isDesktop, openExternalUrl } from '../../lib/desktop';
import { DELETE_ARM_MS } from '../../lib/agentDraft';
import { failureText } from '../../lib/failureText';
import { useAgents } from '../../hooks/useAgents';
import { agentOf, othersIn, slackAppLink, slackRoutes, useInvalidateSlack, useSlackStatus, SUPER_TARGET } from '../../api/slack';
import { AddButton, AllowAgain, ReAddButton, hostWhy } from './SlackSettings';
import '../access/access.css';
import './slack.css';

/**
 * A member's "Slack" section (slack-uye-botlari, approved drawings b1 and b2). The member is its
 * own Slack app: not in Slack yet (b1) it offers "Add to Slack"; in Slack (b2) it lists the
 * channels it is in with a tick each (unticked = kept quiet there, without leaving the channel),
 * the other agents of this Mac in the same channel, "Open in Slack" and "Remove from Slack".
 * Slack not connected on this Mac: one line pointing at Settings › Slack.
 */
export function SlackMemberSection({ slug, name }: { slug: string; name: string }) {
  const { t } = useI18n();
  const status = useSlackStatus();
  if (!isDesktop()) return null;
  const s = status.data;
  const a = agentOf(s, slug);
  const chip = !s || !s.connected ? null : a?.state === 'installed'
    ? <span className="acc-chip slk-chip--good">{t('slack.agent.in')}</span>
    : a?.state === 'url-set'
      ? <span className="acc-chip slk-chip--wait">{t('slack.agent.waiting')}</span>
      : <span className="acc-chip">{t('slack.agent.notInShort')}</span>;
  return (
    <section className="agp-section slk-member" aria-label={t('slack.member.title')} data-section="slack" data-testid="slack-member">
      <div className="slk-member-head">
        <h3 className="agp-h">{t('slack.member.title')}</h3>
        {chip}
      </div>
      {!s ? (
        <p className={status.isError ? 'acc-error' : 'acc-hint'}>{status.isError ? t('slack.error.load') : t('slack.loading')}</p>
      ) : !s.connected ? (
        <p className="acc-hint" data-testid="slack-member-off">{t('slack.member.notConnected')}</p>
      ) : a?.state === 'installed' && a.missingScopes?.length ? (
        <>
          <p className="acc-hint" data-testid="slack-member-rescope">{t('slack.agent.rescope')}</p>
          <ReAddButton target={slug} disabledWhy={hostWhy(s.host, t)} />
          <MemberChannels slug={slug} name={name} />
        </>
      ) : a?.state === 'installed' ? (
        <MemberChannels slug={slug} name={name} />
      ) : (
        <>
          <p className="acc-hint">
            {t(a?.state === 'url-set' ? 'slack.member.waitAllow' : 'slack.member.add')
              .replace(/\{name\}/g, name).replace('{workspace}', s.workspace ?? t('slack.workspace.yours'))}
          </p>
          {a?.state === 'url-set'
            ? <AllowAgain target={slug} label={t('slack.allow.again')} />
            : <AddButton target={slug} disabledWhy={hostWhy(s.host, t)} />}
          <p className="acc-hint">{t('slack.member.people').replace(/\{name\}/g, name)}</p>
        </>
      )}
    </section>
  );
}

/** Drawing b2: the channels this member is in, a tick each, and its two links. */
function MemberChannels({ slug, name }: { slug: string; name: string }) {
  const { t } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateSlack();
  const status = useSlackStatus();
  const agents = useAgents();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), DELETE_ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  const s = status.data!;
  const a = agentOf(s, slug)!;
  const nameOf = (target: string) => (target === SUPER_TARGET ? s.project.name : agents.data?.find((x) => x.slug === target)?.title || target);

  const run = async (key: string, call: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try { await call(); await invalidate(); } catch (e) { setError(failureText(e, t, t('slack.error.generic'))); } finally { setBusy(null); }
  };
  const remove = () => {
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    void run('remove', () => slackRoutes(api).remove(slug));
  };

  return (
    <>
      <p className="slk-member-who">@{a.name}{s.workspace ? ` · ${s.workspace}` : ''}</p>
      <h4 className="slk-member-sub">{t('slack.member.answersIn')}</h4>
      {a.channels === null ? (
        <p className="acc-hint slk-none">{t('slack.channels.unknown')}</p>
      ) : a.channels.length === 0 ? (
        <p className="acc-hint slk-none">{t('slack.channels.none').replace('{name}', a.name)}</p>
      ) : (
        <ul className="slk-channels" aria-label={t('slack.member.answersIn')}>
          {a.channels.map((c) => {
            const quiet = a.muted.includes(c.id);
            const also = othersIn(s, c.id, slug).map((o) => nameOf(o.target));
            return (
              <li key={c.id}>
                <label className="slk-channel">
                  <input type="checkbox" className="acc-check" checked={!quiet} disabled={busy === c.id}
                    onChange={(e) => void run(c.id, () => slackRoutes(api).mute(slug, c.id, !e.target.checked))} />
                  <span className="slk-channel-name">#{c.name}</span>
                  {quiet
                    ? <span className="acc-chip">{t('slack.channel.quiet')}</span>
                    : also.length > 0 && <span className="acc-chip">{t('slack.channel.also').replace('{names}', also.join(', '))}</span>}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <p className="acc-hint">{t('slack.member.invite').replace(/\{name\}/g, a.name)}</p>
      <p className="acc-hint">{t('slack.member.untick').replace(/\{name\}/g, name)}</p>
      {error && <p className="acc-error" role="alert">{error}</p>}
      <div className="slk-links">
        <button type="button" className="acc-link" onClick={() => void openExternalUrl(slackAppLink(a.appId))}>{t('slack.open')}</button>
        <button type="button" className={`acc-link acc-link--danger${armed ? ' is-armed' : ''}`} onClick={remove} disabled={busy === 'remove'} data-testid="slack-remove">
          {armed ? t('slack.remove.confirm') : t('slack.remove')}
        </button>
      </div>
    </>
  );
}

/** The profile row's value: "In Slack", "Waiting on you" or "Not in Slack". */
export function useSlackMemberValue(slug: string): string {
  const { t } = useI18n();
  const status = useSlackStatus();
  if (!status.data) return '';
  const a = agentOf(status.data, slug);
  return t(a?.state === 'installed' ? 'slack.agent.in' : a?.state === 'url-set' ? 'slack.agent.waiting' : 'slack.agent.notInShort');
}
