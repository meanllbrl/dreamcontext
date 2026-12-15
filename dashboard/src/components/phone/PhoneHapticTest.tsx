import { useEffect, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { armedCount, hapticLog, iosVersion, readHapticEnv, tapEngine, type HapticKind, type HapticMethod } from '../../lib/haptics';

const KINDS: HapticKind[] = ['selection', 'light', 'medium', 'success', 'error'];

/**
 * The haptic test (owner, 2026-12-11 "bu da yok"): one button per kind, a line naming the device
 * and the engine that ran, and the iPhone's own switch as the baseline. Each button is a plain
 * shared control tagged `data-haptic`, so it ticks through the SAME path every screen uses
 * (lib/haptics.ts), not a path of its own.
 */
export function PhoneHapticTest({ onBack }: { onBack: () => void }) {
  const { t } = useI18n();
  const [last, setLast] = useState<{ kind: HapticKind; method: HapticMethod } | null>(null);
  const [armed, setArmed] = useState(0);
  useEffect(() => {
    const id = window.setTimeout(() => setArmed(armedCount()), 300);
    return () => window.clearTimeout(id);
  }, []);
  const env = readHapticEnv();
  const ua = navigator.userAgent || '';
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true
    || (window.matchMedia?.('(display-mode: standalone)').matches ?? false);
  const device = [
    env.ios ? (iosVersion(ua) ?? 'iOS') : env.vibrate ? 'Android' : t('phone.haptic.desktop'),
    standalone ? t('phone.haptic.homeScreen') : t('phone.haptic.browser'),
  ].join(' · ');
  const engine = tapEngine(env);
  // Read after the tap's own click has run through the delegate (capture) and the switch.
  const after = () => window.setTimeout(() => {
    const l = hapticLog.at(-1);
    setLast(l ? { kind: l.kind, method: l.method } : null);
    setArmed(armedCount());
  }, 0);
  return (
    <div className="pg-disc-body" data-testid="pg-haptic-test">
      <div className="pg-disc-state" data-testid="pg-haptic-engine">
        {device} · {t('phone.haptic.engine')}: {t(`phone.haptic.m.${engine}`)}{env.ios ? ` · ${t('phone.haptic.armed')}: ${armed}` : ''}
      </div>
      <div className="pg-haptic-grid">
        {KINDS.map((k) => (
          <button key={k} type="button" className="pg-disc-btn" data-haptic={k} data-testid={`pg-haptic-${k}`} onClick={after}>
            {t(`phone.haptic.k.${k}`)}
          </button>
        ))}
      </div>
      <p className="pg-disc-note" data-testid="pg-haptic-last" aria-live="polite">
        {last ? `${t('phone.haptic.last')}: ${t(`phone.haptic.k.${last.kind}`)} · ${t(`phone.haptic.m.${last.method}`)}` : t('phone.haptic.tapOne')}
      </p>
      {env.ios ? (
        <label className="pg-disc-row" data-haptic="off">
          <span className="pg-disc-row-l">{t('phone.haptic.native')}</span>
          <input type="checkbox" {...{ switch: '' }} data-testid="pg-haptic-native" />
          <span className="pg-disc-note">{t('phone.haptic.nativeNote')}</span>
        </label>
      ) : null}
      {env.ios ? <p className="pg-disc-note">{t('phone.haptic.iosNote')}</p> : null}
      <button type="button" className="pg-disc-btn" data-haptic="light" data-testid="pg-haptic-back" onClick={onBack}>{t('phone.haptic.back')}</button>
    </div>
  );
}
