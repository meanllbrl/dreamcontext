/**
 * The Super stages kept warm (owner rule ke3yf6j767: a chat opens almost instantly).
 *
 * A switch between Supers (a member's stage and main's, or two members') used to unmount the
 * stage it left, and that stage's chat went to the hidden garage (`display: none`). Coming back
 * then built the whole stage again and laid out the Super's entire transcript from scratch: the
 * longer the conversation, the longer the screen froze (1.2 s on the owner's Mac).
 *
 * Now the stage left behind stays mounted, hidden (`data-warm`: invisible, inert, its layout kept)
 * with its chat still in its centre slot, so going back only shows it again. Main's stage is always
 * kept; of the members', the `members` most recently shown. Pure bookkeeping: the caller renders
 * what `render` returns, in the order returned (first shown first, so no stage's DOM ever moves:
 * a moved node is laid out again, and an iframe in it reloads).
 */
import type { ReactElement } from 'react';

/** How many members' stages stay warm besides main's (each holds its chat's DOM). */
export const WARM_MEMBER_STAGES = 2;

export interface WarmStages {
  /** The stages to render this frame: the active one as given, every other kept one as `hide` made it. */
  render(active: string, element: ReactElement): ReactElement[];
  /** The kept stages that are not the active one (their chats stay in their own slots). */
  hiddenIds(active: string): string[];
  /** Every stage leaves (the stage is not shown at all: the chats are back in panes). */
  clear(): void;
}

export function createWarmStages(opts: {
  main: string;
  /** The hidden copy of a stage's last element (its own props, told it is not shown). */
  hide: (element: ReactElement) => ReactElement;
  members?: number;
}): WarmStages {
  const limit = opts.members ?? WARM_MEMBER_STAGES;
  /** Insertion order = DOM order: a stage keeps its place for as long as it is kept. */
  const kept = new Map<string, ReactElement>();
  /** Least recently shown first. */
  let used: string[] = [];
  /** One hidden element per stage while its last element is the same: React skips it entirely. */
  const hidden = new Map<string, { from: ReactElement; to: ReactElement }>();

  const hiddenOf = (id: string, el: ReactElement): ReactElement => {
    const memo = hidden.get(id);
    if (memo && memo.from === el) return memo.to;
    const to = opts.hide(el);
    hidden.set(id, { from: el, to });
    return to;
  };

  return {
    render(active, element) {
      kept.set(active, element);
      used = [...used.filter((id) => id !== active), active];
      const members = used.filter((id) => id !== opts.main);
      const keep = new Set([opts.main, ...members.slice(-Math.max(1, limit))]);
      keep.add(active);
      for (const id of [...kept.keys()]) {
        if (keep.has(id)) continue;
        kept.delete(id);
        hidden.delete(id);
        used = used.filter((x) => x !== id);
      }
      hidden.delete(active);
      return [...kept.entries()].map(([id, el]) => (id === active ? el : hiddenOf(id, el)));
    },
    hiddenIds(active) {
      return [...kept.keys()].filter((id) => id !== active);
    },
    clear() {
      kept.clear();
      hidden.clear();
      used = [];
    },
  };
}
