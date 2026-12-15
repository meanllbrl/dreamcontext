import type { ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { CopyButton, HandsfreeQr } from './HandsfreeParts';

/**
 * The Mac panel's "Telefon adresin" card (D20): the address with the "Kalıcı" chip when it never
 * changes (the dreamcontext.app address or the owner's own domain), "Kopyala", and, while a
 * pairing runs, the QR beside its hints. A quick address gets no chip and no "never changes" line.
 */
export function MacAddressCard({ url, permanent, temporary, qr, qrLines, foot }: {
  url: string;
  permanent: boolean;
  /** A run on a temporary address although the Mac has a permanent one (the fallback): said so. */
  temporary?: boolean;
  /** The one-time pairing URL, while it is shown. */
  qr?: string | null;
  qrLines?: string[];
  foot?: ReactNode;
}) {
  const { t } = useI18n();
  const shown = url.replace(/^https:\/\//, '').replace(/\/$/, '');
  return (
    <div className="hf-card hf-mac-address" data-testid="hf-mac-address-card">
      <div className="hf-mac-row">
        <p className="hf-quiet">{t(temporary ? 'handsfree.mac.tempAddress' : 'handsfree.mac.phoneAddress')}</p>
        {permanent && <span className="hf-chip" data-tone="good" data-testid="hf-mac-permanent">{t('handsfree.mac.kept')}</span>}
      </div>
      <code className="hf-mono hf-url" data-testid="hf-mac-url">{shown}</code>
      {qr ? (
        <div className="hf-link" data-testid="hf-mac-qr">
          <HandsfreeQr value={qr} label={t('handsfree.mac.pair')} />
          <div className="hf-mac-qr-text">
            {(qrLines ?? []).map((line) => <p key={line} className="hf-quiet">{line}</p>)}
          </div>
        </div>
      ) : (
        <div className="hf-actions"><CopyButton text={url} testId="hf-mac-copy-url" plain /></div>
      )}
      {!qr && permanent && <p className="hf-quiet">{t('handsfree.mac.addressForever')}</p>}
      {foot}
    </div>
  );
}
