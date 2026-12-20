import type { ReactNode } from 'react';
import './MoreWaiting.css';

/**
 * "N more waiting": the one look for what waits behind the item shown. The bar draws it beside
 * its head (`JobBar`); an open question card draws it on its own line under the card
 * (`under`, bekleyen-soru-gorunur, owner 13 Dec), so the card itself owns no class of its own.
 */
export function MoreWaiting({ children, under = false }: { children: ReactNode; under?: boolean }) {
  return (
    <span className="super-queue-more" data-under={under || undefined} data-testid={under ? 'super-question-behind' : undefined}>
      {children}
    </span>
  );
}
