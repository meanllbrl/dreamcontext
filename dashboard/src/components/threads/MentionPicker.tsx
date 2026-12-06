import { useMemo, type ReactNode } from 'react';
import type { PeerMention } from '../../lib/agentComposer';
import { useI18n } from '../../context/I18nContext';
import { initials, mentionRows, rowsAsPeerMentions, tintSlot, type MentionRow, type ThreadTarget } from './threadsModel';

/**
 * The `@` picker of a thread (Decision 8, drawing 4). NOT a second picker: the thread panel's
 * text box is the chat's real Composer, and its own `@` menu (`.chat-cmp-mention`, the keyboard
 * handling, the token rewrite, the highlight mirror) draws these rows. This file only turns the
 * server's targets (`GET /api/threads/targets`) into the `PeerMention` shape that menu speaks, in
 * the drawn order with no group headers (this thread, Super Agents, team members, global team),
 * and draws each row's face.
 *
 * The Composer writes `@<token>` with no spaces, so a Super Agent's token is
 * `@SuperAgent-<project>`; the project and what the target does ride on the line under it.
 */
export interface ThreadMentions {
  rows: MentionRow[];
  mentions: PeerMention[];
  renderFace: (p: PeerMention) => ReactNode;
}

export function useThreadMentions(targets: readonly ThreadTarget[] | undefined): ThreadMentions {
  const { t } = useI18n();
  return useMemo(() => {
    const rows = mentionRows(targets ?? [], t);
    const byToken = new Map(rows.map((r) => [r.token, r]));
    const renderFace = (p: PeerMention) => {
      const row = byToken.get(p.vault);
      return <MentionFace row={row ?? null} fallback={p.vault} />;
    };
    return { rows, mentions: rowsAsPeerMentions(rows), renderFace };
  }, [targets, t]);
}

function MentionFace({ row, fallback }: { row: MentionRow | null; fallback: string }) {
  if (row?.kind === 'super') {
    return <span className="th-mface th-mface--gem" data-testid="threads-mention-face"><GemGlyph /></span>;
  }
  const name = row?.name ?? fallback;
  return (
    <span className={`th-mface th-tint-${tintSlot(name)}`} data-unavailable={row && !row.available ? 'true' : undefined} data-testid="threads-mention-face">
      {initials(name)}
    </span>
  );
}

/** The Super Agent's gem, the mark its rows carry in the drawings. */
export function GemGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <path d="M8 14.5 1.8 6.6 4.2 2.5h7.6l2.4 4.1z" fill="currentColor" />
    </svg>
  );
}
