import { useI18n } from '../../context/I18nContext';
import { confirmAction } from '../../lib/desktop';
import { fill } from './HandsfreeParts';
import type { MacDevice } from './macContract';

/** "Son kullanım bugün 14:02": "şimdi" inside two minutes, "bugün HH:MM" the same day, else the date. */
export function lastUsedText(iso: string | undefined, t: (k: string) => string, now: number = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return '';
  const when = now - at < 2 * 60_000
    ? t('handsfree.mac.justNow')
    : new Date(at).toDateString() === new Date(now).toDateString()
      ? fill(t('handsfree.mac.todayAt'), { time: new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })
      : new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
  return fill(t('handsfree.mac.lastUsed'), { when });
}

/**
 * The Mac panel's "Bağlı telefonlar" (D5, D20): each phone with its kept/session mark ("Kalıcı"
 * stays across Return, "Dönüş'te çıkar" goes at Return), its last use and "Çıkar"; "Hepsini
 * çıkar" for every one. Both cut a turn a phone is running, so both ask first in the app's own
 * dialog (a browser confirm is a silent no-op in the app's webview).
 */
export function MacDevices({ devices, busy, act, onChanged }: {
  devices: MacDevice[];
  busy: boolean;
  act: (key: string, method: 'post' | 'delete', path: string) => Promise<unknown>;
  onChanged: () => void;
}) {
  const { t } = useI18n();

  const revokeAll = async () => {
    const ok = await confirmAction({
      title: t('handsfree.mac.revokeAllConfirmTitle'),
      body: fill(t('handsfree.mac.revokeAllConfirmBody'), { n: String(devices.length) }),
      confirmLabel: t('handsfree.mac.revokeAll'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    await act('revoke', 'post', 'devices/revoke-all');
    onChanged();
  };
  const revokeOne = async (d: MacDevice) => {
    const ok = await confirmAction({
      title: fill(t('handsfree.mac.revokeOneTitle'), { label: d.label }),
      body: t('handsfree.mac.revokeOneBody'),
      confirmLabel: t('handsfree.mac.revokeOne'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    await act('revoke', 'post', `devices/${encodeURIComponent(d.id)}/revoke`);
    onChanged();
  };

  return (
    <div className="hf-card hf-mac-devices" data-testid="hf-mac-devices">
      <div className="hf-mac-row">
        <p className="hf-quiet">{t('handsfree.mac.devices')}</p>
        {devices.length > 0 && (
          <button type="button" className="hf-btn hf-btn--sm hf-btn--danger-quiet" data-testid="hf-mac-revoke-all" disabled={busy} onClick={() => void revokeAll()}>{t('handsfree.mac.revokeAll')}</button>
        )}
      </div>
      {devices.length === 0 ? <p className="hf-quiet">{t('handsfree.mac.noDevices')}</p> : (
        <ul className="hf-mac-device-list">
          {devices.map((d) => (
            <li key={d.id} className="hf-mac-device" data-testid="hf-mac-device" data-kept={d.kept ? 'yes' : 'no'}>
              <span className="hf-mac-device-text">
                <span className="hf-mac-device-name">
                  {d.label}
                  <span className="hf-chip" data-tone={d.kept ? 'good' : undefined}>{d.kept ? t('handsfree.mac.kept') : t('handsfree.mac.session')}</span>
                </span>
                <span className="hf-quiet">{lastUsedText(d.lastSeen ?? d.createdAt, t)}</span>
              </span>
              <button type="button" className="hf-btn hf-btn--sm" data-testid="hf-mac-revoke-one" disabled={busy} onClick={() => void revokeOne(d)}>{t('handsfree.mac.revokeOne')}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
