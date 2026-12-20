import { useEffect, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { usePhoneLink } from './phoneState';
import './phoneFoot.css';

/** Chrome's install offer (not in the DOM typings). */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Captured at module load: Chrome fires it once, early, often before any component mounts. */
let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    listeners.forEach((fn) => fn());
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    listeners.forEach((fn) => fn());
  });
}

function standalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
}

function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/**
 * The install offer on the phone (D6, D7): only on an address that never changes (a quick
 * address would install an app that points nowhere tomorrow) and only in the browser, never in
 * the installed app. Android: Chrome's own prompt behind one button. iPhone: Safari has no
 * prompt, so one line says where the menu is.
 */
export function InstallApp() {
  const { t } = useI18n();
  const link = usePhoneLink();
  const [, bump] = useState(0);
  useEffect(() => {
    const fn = () => bump((n) => n + 1);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  if (link.state?.fixedHost !== true || standalone()) return null;
  if (deferred) {
    const offer = deferred;
    return (
      <p className="mchat-push-note mfoot-open" data-testid="install-app">
        <button type="button" className="mchat-push-btn" data-testid="install-app-btn" onClick={() => {
          void offer.prompt().then(() => offer.userChoice).finally(() => { deferred = null; bump((n) => n + 1); });
        }}>{t('handsfree.install.button')}</button>
      </p>
    );
  }
  if (isIos()) return <p className="mchat-push-note mfoot-open" data-testid="install-app-ios">{t('handsfree.install.ios')}</p>;
  return null;
}
