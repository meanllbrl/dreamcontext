import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../context/I18nContext';
import { useApi } from '../../context/VaultContext';
import { SettingGroup, SettingRow, Toggle } from './SettingRow';
import { SaveMark, useInstantSave } from './useInstantSave';
import { BETA_FEATURES_KEY } from '../../hooks/useBetaFeatures';
import { channelStatusLine, updateStatusLine, versionLabel, type UpdateChannelView } from '../../lib/selfUpdateStatus';
import { consumeUpdateCheckRequest, UPDATE_CHECK_EVENT } from '../../lib/updateCheckRequest';
import './AutoUpdateSetting.css';

const CHANNEL_KEY = ['launcher-update-channel'];

/**
 * Settings › General › Software update (2026-12-15, owner chose it from the mockups): the running
 * version with its channel and build, whether it is up to date and when that was checked, a
 * "Check for updates" button, and the Beta program switch. The app menu's "Check for Updates…"
 * opens this card and runs the same check. The check compares the app on disk with its channel's
 * newest release (POST /api/launcher/app-update-check); a newer one installs in the background
 * and the line says so. Nothing here asks npm.
 *
 * `top`: the card opens a page (Settings window, General); otherwise it follows a list above it
 * (classic Settings) and is set off by a rule.
 */
export function AutoUpdateSetting({ top = false }: { top?: boolean } = {}) {
  const { t } = useI18n();
  const api = useApi();
  const queryClient = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const channelSave = useInstantSave();
  const { data: channel } = useQuery({
    queryKey: CHANNEL_KEY,
    queryFn: () => api.get<UpdateChannelView>('/launcher/update-channel'),
    // While an install is on its way the line follows it closely; otherwise once a minute.
    refetchInterval: (q) => (q.state.data?.lastCheck?.state === 'installing' ? 5_000 : 60_000),
  });
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // The owner's own click (owner key): an agent's loopback call cannot move this Mac to Beta.
  const toggleBeta = (next: boolean) => {
    void channelSave.save(async () => {
      await queryClient.cancelQueries({ queryKey: CHANNEL_KEY });
      const view = await api.ownerPost<UpdateChannelView>('/launcher/update-channel', { channel: next ? 'beta' : 'stable' });
      queryClient.setQueryData(CHANNEL_KEY, view);
      // The beta-only surfaces follow the switch at once.
      void queryClient.invalidateQueries({ queryKey: BETA_FEATURES_KEY });
    });
  };

  // One check at a time: the button and the menu's ask can arrive together.
  const checkingRef = useRef(false);
  const check = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      await queryClient.cancelQueries({ queryKey: CHANNEL_KEY });
      const view = await api.post<UpdateChannelView>('/launcher/app-update-check', {});
      queryClient.setQueryData(CHANNEL_KEY, view);
    } catch {
      // The record keeps the reason when the server got that far; otherwise the line says "did not finish".
      await queryClient.invalidateQueries({ queryKey: CHANNEL_KEY });
    } finally {
      checkingRef.current = false;
      setChecking(false);
      setNow(Date.now());
    }
  }, [api, queryClient]);

  // The app menu's "Check for Updates…" opened Settings here: run the check it asked for.
  useEffect(() => {
    if (consumeUpdateCheckRequest()) void check();
    const onAsk = () => { if (consumeUpdateCheckRequest()) void check(); };
    window.addEventListener(UPDATE_CHECK_EVENT, onAsk);
    return () => window.removeEventListener(UPDATE_CHECK_EVENT, onAsk);
  }, [check]);

  const label = channel ? versionLabel(channel, t) : null;
  const copy = () => {
    if (!label) return;
    void navigator.clipboard?.writeText(label).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => { /* clipboard refused: the label stays selectable */ });
  };

  const status = channel ? updateStatusLine(channel, checking, now, t) : null;
  const meta = channel
    ? [
        t(channel.channel === 'beta' ? 'settings.version.channel.beta' : 'settings.version.channel.stable'),
        channel.build ? `build ${channel.build}` : null,
        channel.source === 'local' ? t('settings.update.local') : null,
      ].filter(Boolean).join(' · ')
    : '';
  const installing = channel?.lastCheck?.state === 'installing' && !channel.restartToFinish && status?.tone === 'busy';

  return (
    <div className={top ? 'settings-self-update settings-self-update--top' : 'settings-self-update'}>
      <SettingGroup title={t('settings.update.group')}>
        <SettingRow
          title={channel ? `dreamcontext ${channel.version}` : t('settings.version.label')}
          hint={
            <span className="settings-update-meta" data-testid="version-label" title={label ?? undefined}>
              {meta}
              {status && (
                <>
                  {meta ? ' · ' : ''}
                  <span className={`settings-update-status settings-update-status--${status.tone}`} data-testid="update-status">{status.text}</span>
                </>
              )}
            </span>
          }
          control={
            <div className="settings-version">
              <button type="button" className="settings-version-copy" onClick={copy} disabled={!label} data-testid="version-copy">
                {copied ? t('settings.version.copied') : t('settings.version.copy')}
              </button>
              <button
                type="button"
                className="settings-update-check"
                onClick={() => void check()}
                disabled={!channel || checking || installing || !channel.desktop}
                data-testid="update-check"
              >
                {t('settings.update.check')}
              </button>
            </div>
          }
        />
        <SettingRow
          labelled
          title={t('settings.beta.label')}
          hint={t('settings.beta.hint')}
          status={<SaveMark state={channelSave.state} />}
          control={
            <Toggle
              checked={channel?.channel === 'beta'}
              disabled={!channel || !channel.desktop || channelSave.state.kind === 'saving'}
              onChange={toggleBeta}
            />
          }
        />
        {channel && (channel.staysUntilStable || !channel.desktop) && (
          <p className="settings-field-hint" data-testid="update-channel-status">{channelStatusLine(channel, t)}</p>
        )}
      </SettingGroup>
    </div>
  );
}
