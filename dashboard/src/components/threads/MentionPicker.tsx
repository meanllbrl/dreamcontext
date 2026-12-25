import { useMemo, type ReactNode } from 'react';
import type { PeerMention } from '../../lib/agentComposer';
import { useI18n } from '../../context/I18nContext';
import { ThreadFace } from './ThreadMessage';
import {
  initials, mentionRows, readRecentMentions, rowsAsPeerMentions, tintSlot,
  type MentionNear, type MentionRow, type RowAuthor, type ThreadTarget,
} from './threadsModel';

/**
 * The `@` picker of a thread (Decision 8, drawing 4). NOT a second picker: the thread panel's
 * text box is the chat's real Composer, and its own `@` menu (`.chat-cmp-mention`, the keyboard
 * handling, the filter, the token rewrite, the highlight mirror) draws these rows. This file only
 * turns the server's targets (`GET /api/threads/targets`) into the `PeerMention` shape that menu
 * speaks, under headings, nearest first (In this thread, Recent, the post's project, the other
 * projects, Global team), and draws each row on ONE line: the face the app already gives that
 * agent (`ThreadFace`), its name, and quieter its job ("Fisher · Test hakemi" is Fisher, Test
 * hakemi) or, where the heading does not say it, its project; a short "off" mark only when it
 * cannot take a message now. The Composer draws the headings and the line under the list.
 *
 * The Composer writes `@<token>` with no spaces, so a Super Agent's token is
 * `@SuperAgent-<project>`; a posted message draws it as "@Super Agent · <project>".
 */
export interface ThreadMentions {
  rows: MentionRow[];
  mentions: PeerMention[];
  renderFace: (p: PeerMention) => ReactNode;
  renderRow: (p: PeerMention) => ReactNode;
}

export function useThreadMentions(targets: readonly ThreadTarget[] | undefined, near: Omit<MentionNear, 'recent'> = {}, recentKey = 0): ThreadMentions {
  const { t } = useI18n();
  const project = near.project ?? null;
  return useMemo(() => {
    const rows = mentionRows(targets ?? [], t, { project, recent: readRecentMentions() });
    const byToken = new Map(rows.map((r) => [r.token, r]));
    const renderFace = (p: PeerMention) => {
      const row = byToken.get(p.vault);
      return <MentionFace row={row ?? null} fallback={p.vault} />;
    };
    const renderRow = (p: PeerMention) => {
      const row = byToken.get(p.vault);
      if (!row) return <span className="th-mrow"><b className="th-mrow-name">@{p.vault}</b></span>;
      return (
        <span className="th-mrow" data-testid="threads-mention-row" data-unavailable={row.available ? undefined : 'true'} title={row.available ? undefined : row.reason}>
          <MentionFace row={row} fallback={p.vault} />
          <b className="th-mrow-name">{row.short}</b>
          {row.beside && <span className="th-mrow-where">{row.beside}</span>}
          {!row.available && <span className="th-mrow-off">{t('threads.mention.off')}</span>}
        </span>
      );
    };
    return { rows, mentions: rowsAsPeerMentions(rows), renderFace, renderRow };
    // `recentKey` re-reads the recent names after a send.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets, t, project, recentKey]);
}

/** A row's face: the same `ThreadFace` its posts wear (photo, figure, the Super's logo or gem). */
function MentionFace({ row, fallback }: { row: MentionRow | null; fallback: string }) {
  const name = row?.name ?? fallback;
  const author: RowAuthor = {
    name,
    gem: row?.kind === 'super',
    tint: tintSlot(name),
    initials: initials(name),
    project: row?.project ?? undefined,
    ...(row?.face ? { face: row.face } : {}),
    ...(row?.photo ? { photo: row.photo } : {}),
    ...(row?.logo !== undefined ? { logo: row.logo } : {}),
  };
  return (
    <span className="th-mface-wrap" data-unavailable={row && !row.available ? 'true' : undefined} data-testid="threads-mention-face">
      <ThreadFace author={author} size={28} />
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
