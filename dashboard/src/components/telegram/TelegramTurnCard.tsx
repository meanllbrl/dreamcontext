import type { ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import './telegram.css';
import { BrandLogo, type BrandName } from '../brand/BrandLogo';

/**
 * An owner message that came from another surface, in the Super chat. It is drawn like any of his
 * own bubbles, full text, nothing to open (owner 2026-11-08); a small chip sits on top as a header,
 * the same pill a board element or attachment wears in his bubble (`chat-msg-user-ref`). The
 * Super's answer still links under it by its ref (replyLinks).
 *
 * Default: his Telegram message ("Telegram"). A room request (slack-oda-gorunum) passes its carrier
 * and `label` ("#test_dc · Mehmet"): the same chip, the room's logo and who wrote where.
 */
export function TelegramTurnCard({ children, brand = 'telegram', label }: { children: ReactNode; brand?: BrandName; label?: string }) {
  const { t } = useI18n();
  return (
    <div className="tg-turn" data-testid="tg-turn-card" data-brand={brand}>
      <div className="chat-msg-user-media">
        <span className="chat-msg-user-ref tg-turn-chip" data-testid="tg-turn-chip">
          <BrandLogo name={brand} size={12} />
          {label ?? t('telegram.card.chip')}
        </span>
      </div>
      {children}
    </div>
  );
}
