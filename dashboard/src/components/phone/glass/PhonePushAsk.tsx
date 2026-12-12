import { useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { pushAskVisible, readAskLater, usePushOptIn, writeAskLater } from '../../handsfree/phone/PushOptIn';
import { PhoneNotice } from './PhoneNotice';

/**
 * The one tap that turns this phone's notifications on (owner 2026-12-12: a Super question never
 * reached the closed app). Shown wherever the app opens, under the header, only while notifications
 * are off here and the system has never asked (`pushAskVisible`): the tap is the gesture iOS needs
 * for its prompt. "Not now" puts it away for a few days; the Mac disc's sheet keeps the same button
 * and says whether notifications are on for this phone.
 */
export function PhonePushAsk() {
  const { t } = useI18n();
  const push = usePushOptIn();
  const [laterAt, setLaterAt] = useState<number | null>(() => readAskLater());
  if (!pushAskVisible({ state: push.state, askable: push.askable, checked: push.checked, laterAt, now: Date.now() })) return null;
  const later = () => { const now = Date.now(); writeAskLater(now); setLaterAt(now); };
  return (
    <div className="pg-shell-notice pg-push-ask">
      <PhoneNotice
        tone="info"
        icon="bell"
        title={t('handsfree.push.askTitle')}
        body={push.failed ? t('handsfree.push.failed') : t('handsfree.push.askBody')}
        action={push.busy ? t('handsfree.push.enabling') : t('handsfree.push.askAction')}
        onAction={() => void push.turnOn()}
        actionDisabled={push.busy}
        onClose={later}
        closeLabel={t('handsfree.push.askLater')}
        testId="pg-push-ask"
      />
    </div>
  );
}
