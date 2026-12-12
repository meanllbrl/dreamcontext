import type { ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import './telegram.css';
import { BrandLogo } from '../brand/BrandLogo';

/**
 * An owner message that came from Telegram, in the Super chat. It is drawn like any of his own
 * bubbles, full text, nothing to open (owner 2026-11-08); a small "Telegram" chip sits on top as
 * a header, the same pill a board element or attachment wears in his bubble
 * (`chat-msg-user-ref`). The Super's answer still links under it by its ref (replyLinks).
 */
export function TelegramTurnCard({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="tg-turn" data-testid="tg-turn-card">
      <div className="chat-msg-user-media">
        <span className="chat-msg-user-ref tg-turn-chip" data-testid="tg-turn-chip">
          <BrandLogo name="telegram" size={12} />
          {t('telegram.card.chip')}
        </span>
      </div>
      {children}
    </div>
  );
}
