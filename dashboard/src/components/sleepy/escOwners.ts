/**
 * Who owns an Esc. Several listeners on `window` answer the key (the surface folds, a filter ends,
 * a recording is thrown away), and listeners on one node run in the order they were added, so none
 * can rely on another's `stopPropagation`: each asks here first.
 */
import { onScreen } from '../../lib/voice/pushToTalkScope';

/** What owns Esc over a chat: a menu, a picker, a viewer, a drag on the stage. */
export const ESC_OWNERS = [
  '.agent-new-menu', '.agent-tab-menu', '.image-viewer', '.pdf-viewer', '.fullscreen-overlay', '.quest-receipt-scrim',
  '.chat-cmp-ref-pop', '.chat-find', '.tw-window', '.ns-team-list', '.aid-scrim', '.app-popup-scrim', '.super-wd-scrim',
  '.super-group-panel', '.super-size-menu', '.super-add-menu', '.super-surface[data-presenting]:not([data-warm])',
  '.super-surface[data-dragging]', '[data-resizing]', '.phone-agenda-layer', '.ns-menu',
  '.super-zoom[data-inspect]', '[data-testid="super-zoom-clear-ask"]', '.cmd-modal', '.agenda-menu', '.agenda-detail--float', '.agenda-pop',
].join(', ');

/** The composer card with a recording on it, as `data-take` names its face. */
const TAKE_CARD = '.chat-cmp-card[data-take]';

/** An Esc that threw a recording away is still down: its repeats belong to nobody else. */
let escDown = false;
export function holdEsc(): void {
  if (escDown) return;
  escDown = true;
  const up = (e: KeyboardEvent) => { if (e.key === 'Escape') done(); };
  const done = () => {
    escDown = false;
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', done);
  };
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', done);
}

/**
 * The card whose recording this Esc (or Return) is about, or null. One being held: always. One
 * hands free or paused: with the focus in its composer, or nowhere. Only a card on screen counts,
 * and never one under an open menu, viewer or dialog.
 */
export function takeCardForKey(): HTMLElement | null {
  const cards = [...document.querySelectorAll<HTMLElement>(TAKE_CARD)].filter((c) => onScreen(c));
  const held = cards.find((c) => c.dataset.take === 'holding');
  if (held) return held;
  if (!cards.length || document.querySelector(ESC_OWNERS)) return null;
  const at = document.activeElement;
  if (at && at !== document.body) return cards.find((c) => c.closest('.chat-cmp')?.contains(at)) ?? null;
  return cards.find((c) => c.dataset.take === 'locked') ?? cards[0];
}

/** Does a recording own this Esc? */
export function takeOwnsEsc(): boolean {
  return escDown || takeCardForKey() !== null;
}
