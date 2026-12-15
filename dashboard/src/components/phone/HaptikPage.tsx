import { useLayoutEffect } from 'react';
import { useI18n } from '../../context/I18nContext';
import { PhoneHapticTest } from './PhoneHapticTest';
import './phoneHome.css';

/**
 * `/?haptik=1`: the haptic test on a page of its own, the same panel as Mac disc › Haptics › Try.
 * It needs no Mac link (the disc's sheet opens only while the Mac answers), so it is also the page
 * a browser run drives. No API call: it only taps the shared controls.
 */
export default function HaptikPage() {
  const { t } = useI18n();
  useLayoutEffect(() => {
    document.body.dataset.phoneGlass = document.body.dataset.phoneGlass || 'phone';
  }, []);
  return (
    <main className="pg-haptik-page" data-testid="pg-haptik-page">
      <h1 className="phone-agenda-title">{t('phone.haptic.title')}</h1>
      <PhoneHapticTest onBack={() => { window.location.href = '/'; }} />
    </main>
  );
}
