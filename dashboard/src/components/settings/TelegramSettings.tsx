import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useApi } from '../../context/VaultContext';
import { isDesktop } from '../../lib/desktop';
import { DELETE_ARM_MS } from '../../lib/agentDraft';
import { StatusError, TelegramBindSheet } from '../telegram/TelegramBindSheet';
import { TelegramGuide } from '../telegram/TelegramGuide';
import { TelegramGroups } from '../telegram/TelegramGroups';
import { TelegramReachLine, oldestUnreachable } from '../telegram/TelegramReachLine';
import {
  atName, telegramRoutes, useInvalidateTelegram, useTelegramManager, useTelegramStatus,
} from '../../api/telegram';
import '../telegram/telegram.css';

/**
 * Settings → Bağlantılar → Telegram: the device's ONE manager bot (plan X2, Z4, AA3; drawn in
 * settings-telegram-mockup.html). Set up once on this Mac, for every project: after that the Super
 * and every member get their own bot with one tap in Telegram.
 *
 * Not set up: the step-by-step guide's first four steps (TelegramGuide, telegram-rehber C6), the
 * last of them the macOS confirm ("… bu Mac'in Telegram yöneticisi olsun mu?"); the paired user
 * becomes the owner id. Bot Management Mode off: the guide's wait step until it is on.
 * Set up: "Hazır", the manager and who it answers, every bot bound on this Mac, the account-limit
 * note, the own-token fallback and Kaldır. An alarm (another poller, a revoked or rewritten key)
 * replaces it with the warning and "Yeni anahtarı gir". In a browser tab: one line, setup is in
 * the Mac app only.
 */
export function TelegramSettings() {
  const { t } = useI18n();
  const api = useApi();
  const routes = telegramRoutes(api);
  const invalidate = useInvalidateTelegram();
  const desktop = isDesktop();
  const status = useTelegramManager({ enabled: desktop });
  const manager = status.data?.manager ?? null;
  // This project's bound bots and their groups (tg-grup, approved screen 4).
  const project = useTelegramStatus({ enabled: desktop, watch: true });
  const projectBots = (project.data?.rows ?? []).filter((r) => r.state === 'active');
  const alarm = status.data?.alarm ?? null;
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [ownToken, setOwnToken] = useState(false);
  /** "Yeni anahtarı gir" after an alarm: the guide from its paste step, until the new key is live. */
  const [rekey, setRekey] = useState(false);
  const onReady = useCallback(() => setRekey(false), []);
  const refetch = status.refetch;

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), DELETE_ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  // The mode value is seeded in the background when the manager starts (C2): the first read can
  // say "unknown", so read once more shortly after, or an off mode would show as "Hazır".
  useEffect(() => {
    if (!desktop) return;
    const timer = setTimeout(() => void refetch(), 3_000);
    return () => clearTimeout(timer);
  }, [desktop, refetch]);

  if (!desktop) {
    return <div className="tg-settings"><p className="tg-hint" data-testid="tg-settings-browser">{t('telegram.browserOnly')}</p></div>;
  }
  if (status.isLoading) return <div className="tg-settings"><p className="tg-hint">{t('telegram.loading')}</p></div>;
  // A failed read is never "not set up": that would ask for the manager key again for nothing.
  if (status.isError && !status.data && !rekey) return <div className="tg-settings"><StatusError onRetry={() => void status.refetch()} /></div>;

  const remove = () => {
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    routes.managerUnbind().then(invalidate).catch(() => setError(t('telegram.error.generic')));
  };

  const ready = manager?.state === 'active' && !manager.managementOff;
  let body;
  if (rekey) {
    // The guide's paste step carries its own Vazgeç back to the alarm while the manager is in alarm.
    body = <TelegramGuide target={null} name={null} settings startAt="paste" onReady={onReady} />;
  } else if (alarm) {
    body = (
      <>
        <p className="tg-warn" role="alert" data-testid="tg-manager-alarm">{t('telegram.manager.alarm')}</p>
        <p className="tg-hint">{t('telegram.manager.no409')}</p>
        <button type="button" className="tg-btn tg-btn--primary tg-btn--start" onClick={() => setRekey(true)}>{t('telegram.manager.newKey')}</button>
      </>
    );
  } else if (ready) {
    const bots = status.data?.bots ?? [];
    body = (
      <>
        <div className="tg-row-between">
          <p className="tg-member-who">
            {t('telegram.manager.who').replace('{bot}', atName(manager.botUsername))}
            {manager.userLabel && <span>{' · '}{atName(manager.userLabel)}</span>}
          </p>
          <span className="tg-chip tg-chip--good">{t('telegram.manager.ready')}</span>
        </div>
        {status.data?.notice && <p className="tg-warn" data-testid="tg-manager-notice">{status.data.notice}</p>}
        <p className="tg-forward-title">{t('telegram.manager.bots')}</p>
        {bots.length === 0 ? (
          <p className="tg-hint">{t('telegram.manager.noBots')}</p>
        ) : (
          <dl className="tg-bots" data-testid="tg-manager-bots">
            {bots.map((b) => (
              <div key={`${b.projectName}/${b.target}`} style={{ display: 'contents' }}>
                <dt>{b.target === 'super' ? t('telegram.manager.superOf').replace('{project}', b.projectName) : b.label}</dt>
                <dd>{atName(b.botUsername)}</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="tg-hint">{t('telegram.manager.limit')}</p>
        <div className="tg-actions tg-actions--between">
          <button type="button" className="tg-link" onClick={() => setOwnToken(true)}>{t('telegram.ownToken')}</button>
          <button type="button" className="tg-link tg-link--danger" onClick={remove} data-testid="tg-manager-remove">
            {armed ? t('telegram.unbind.confirm') : t('telegram.member.remove')}
          </button>
        </div>
        <p className="tg-hint">{t('telegram.manager.removeNote')}</p>
      </>
    );
  } else {
    // Not set up, mid-setup, or set up with the mode off: the guide (steps 1-4, the mode wait).
    body = <TelegramGuide target={null} name={null} settings />;
  }

  return (
    <div className="tg-settings" data-testid="tg-settings">
      <TelegramReachLine since={oldestUnreachable([project.data?.manager, ...projectBots])} />
      {body}
      {projectBots.map((r) => (
        <div key={r.target} className="tg-group-card" data-testid={`tg-project-bot-${r.target}`}>
          <p className="tg-member-who">
            <b>{r.target === 'super' ? t('telegram.groups.superName') : status.data?.bots.find((b) => b.target === r.target)?.label ?? r.target}</b>
            <span>{' '}{t('telegram.groups.bot').replace('{bot}', atName(r.botUsername))}</span>
          </p>
          <TelegramGroups row={r} />
        </div>
      ))}
      {error && <p className="tg-error" role="alert">{error}</p>}
      {ownToken && <TelegramBindSheet target="super" name={null} startWith="token" onClose={() => setOwnToken(false)} />}
    </div>
  );
}
