import type { ReactNode } from 'react';
import { PhoneNavHeader } from './PhoneNavHeader';

/** What a tapped row already knows of its chat: drawn the moment it is tapped. */
export interface PhoneOpeningFace {
  title: string;
  /** The project's name (the header's quiet line, as on the chat itself). */
  sub: string;
  avatar: ReactNode;
}

/**
 * The tapped chat, from the tap until that chat is on screen (owner 2026-12-13: "Hala tıkladığında
 * böyle takılıyor bir süre", "Hala bu ara ekran geliyor"): its own header and a quiet skeleton of a
 * conversation, never the list held under the finger and never another chat's or an empty chat
 * page. The window draws it over everything under the home (WindowChrome `phoneOpening`) and takes
 * it away when the surface says the chat landed (`ChromeApi.phoneLanded`), when the move is refused,
 * or at its bound. Back returns to the list and drops the move.
 */
export function PhoneChatOpening({ face, onBack, labels }: {
  face: PhoneOpeningFace;
  onBack: () => void;
  labels: { back: string; search: string; closeSearch: string; info: string; opening: string };
}) {
  return (
    // data-move: a stray touch on the skeleton is part of the move, never input that cancels it.
    <div className="pg-opening" data-testid="pg-opening" data-move="true">
      <PhoneNavHeader back={{ count: 0, onBack }} avatar={face.avatar} title={face.title} sub={face.sub} state="idle" labels={labels} />
      <div className="pg-opening-body" role="status" aria-label={labels.opening}>
        <i className="pg-opening-b" data-side="start" />
        <i className="pg-opening-b pg-opening-b--short" data-side="end" />
        <i className="pg-opening-b" data-side="start" />
        <i className="pg-opening-b pg-opening-b--short" data-side="start" />
      </div>
      <div className="pg-opening-cmp" aria-hidden="true" />
    </div>
  );
}
