import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../context/I18nContext';
import { useApi } from '../../context/VaultContext';
import { SettingGroup, SettingRow, Toggle } from './SettingRow';
import { SaveMark, useInstantSave } from './useInstantSave';
import { channelStatusLine, versionLabel, type UpdateChannelView } from '../../lib/selfUpdateStatus';
import './AutoUpdateSetting.css';

const CHANNEL_KEY = ['launcher-update-channel'];

/**
 * Settings → This machine → Version: the running app's version, build and update channel as one
 * copyable label, then "Beta programı" (plan npmsiz-beta C10), the channel switch. On, the app
 * updates from the beta feed; off, from stable, and a build newer than stable stays until stable
 * passes it. Updates come from the app's own feed (the in-app updater), never from npm: nothing
 * here asks the npm registry for a version.
 */
export function AutoUpdateSetting() {
  const { t } = useI18n();
  const api = useApi();
  const queryClient = useQueryClient();
  const [copied, setCopied] = useState(false);

  const channelSave = useInstantSave();
  const { data: channel } = useQuery({
    queryKey: CHANNEL_KEY,
    queryFn: () => api.get<UpdateChannelView>('/launcher/update-channel'),
    refetchInterval: 60_000,
  });
  // The owner's own click (owner key): an agent's loopback call cannot move this Mac to Beta.
  const toggleBeta = (next: boolean) => {
    void channelSave.save(async () => {
      await queryClient.cancelQueries({ queryKey: CHANNEL_KEY });
      const view = await api.ownerPost<UpdateChannelView>('/launcher/update-channel', { channel: next ? 'beta' : 'stable' });
      queryClient.setQueryData(CHANNEL_KEY, view);
    });
  };

  const label = channel ? versionLabel(channel, t) : null;
  const copy = () => {
    if (!label) return;
    void navigator.clipboard?.writeText(label).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => { /* clipboard refused: the label stays selectable */ });
  };

  return (
    <div className="settings-self-update">
      <SettingGroup title={t('settings.version.group')}>
        <SettingRow
          labelled
          title={t('settings.version.label')}
          hint={t('settings.version.hint')}
          control={
            <div className="settings-version">
              <code className="settings-version-label" data-testid="version-label">{label ?? '…'}</code>
              <button type="button" className="settings-version-copy" onClick={copy} disabled={!label} data-testid="version-copy">
                {copied ? t('settings.version.copied') : t('settings.version.copy')}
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
        {channel && <p className="settings-field-hint" data-testid="update-channel-status">{channelStatusLine(channel, t)}</p>}
      </SettingGroup>
    </div>
  );
}
