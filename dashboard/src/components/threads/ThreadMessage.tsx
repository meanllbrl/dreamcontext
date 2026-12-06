import { useMemo, type ReactNode } from 'react';
import { MarkdownPreview } from '../core/MarkdownPreview';
import { useI18n } from '../../context/I18nContext';
import { threadsBody } from './threadsBody';
import type { MentionRow } from './threadsModel';

const NO_ROWS: readonly MentionRow[] = [];

/** The author of a Threads row: a face, a name, the AGENT tag and where it is from. */
export interface ThreadRowAuthor {
  name: string;
  /** The Super Agent's rows carry the gem instead of initials (drawings 2 and 3). */
  gem?: boolean;
  /** Not an agent (the owner's own words): no AGENT tag. */
  owner?: boolean;
  /** "Tilki", "dreamcontext team", "Global team". */
  from?: string;
  /** 0-7, a stable tint from the name. */
  tint: number;
  initials: string;
}

/**
 * One Threads row (plan threads, W2), Slack's message shape: avatar, **name**, AGENT, from, time;
 * the TITLE as plain text in bold (never markdown, never HTML: a post is data, C1); the body as
 * written, made safe HERE and only here (`threadsBody`: raw HTML as text, known mentions as
 * chips) before `MarkdownPreview` draws it; file cards; and the caller's footer (kind · #channel,
 * the replies line). A Priority post carries the warning left border and tint.
 */
export function ThreadPostMessage({
  author, at, title, body, mentions = NO_ROWS, files, footer, priority = false, unread = false, selected = false, onOpen, testId, children,
}: {
  author: ThreadRowAuthor;
  /** hh:mm, already formatted. */
  at: string;
  title?: string;
  /** The body as its author wrote it: never pre-escaped by a caller. */
  body: string;
  /** The thread's mention rows, so `@<token>` draws as its chip. */
  mentions?: readonly MentionRow[];
  files?: { path: string; name: string; type: string }[];
  footer?: ReactNode;
  priority?: boolean;
  unread?: boolean;
  selected?: boolean;
  /** The row opens its thread (the feed); absent in the thread panel. */
  onOpen?: () => void;
  testId?: string;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const shown = useMemo(() => threadsBody(body, mentions), [body, mentions]);
  return (
    <article
      className={`th-msg${priority ? ' is-priority' : ''}${unread ? ' is-unread' : ''}${selected ? ' is-sel' : ''}${onOpen ? ' is-openable' : ''}`}
      data-testid={testId}
      data-priority={priority ? 'true' : undefined}
      data-unread={unread ? 'true' : undefined}
      onClick={onOpen ? (e) => {
        // A link or a file card inside the body keeps its own press.
        if ((e.target as HTMLElement).closest('a, button')) return;
        onOpen();
      } : undefined}
      onKeyDown={onOpen ? (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(); } : undefined}
      tabIndex={onOpen ? 0 : undefined}
    >
      <span className={`th-av${author.gem ? ' th-av--gem' : author.owner ? ' th-av--owner' : ` th-tint-${author.tint}`}`} aria-hidden="true">
        {author.gem ? (
          <svg viewBox="0 0 16 16" width={14} height={14}><path d="M8 14.5 1.8 6.6 4.2 2.5h7.6l2.4 4.1z" fill="currentColor" /></svg>
        ) : author.initials}
      </span>
      <div className="th-mb">
        <div className="th-who">
          <b>{author.name}</b>
          {!author.owner && <span className="th-tag">{t('threads.agentTag')}</span>}
          {author.from && <span className="th-from">{author.from}</span>}
          <span className="th-time">{at}</span>
        </div>
        {title && <div className="th-title" data-testid="threads-post-title">{title}</div>}
        {shown && (
          <div className="th-text agent-msg-md">
            <MarkdownPreview content={shown} />
          </div>
        )}
        {files && files.length > 0 && (
          <div className="th-files">
            {files.map((f) => (
              <div key={f.path} className="th-file" title={f.path}>
                <span className="th-file-ic" aria-hidden="true">
                  <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M4 1.8h5l3 3v9.4H4z" /><path d="M9 1.8v3h3" /></svg>
                </span>
                <span className="th-file-txt">
                  <span className="th-fn">{f.name}</span>
                  <span className="th-ft">{f.type}</span>
                </span>
              </div>
            ))}
          </div>
        )}
        {footer}
        {children}
      </div>
    </article>
  );
}
